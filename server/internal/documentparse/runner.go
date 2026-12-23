package documentparse

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

const (
	maxBytes  = 20 << 20
	maxOutput = 256 << 10
	workerArg = "__agent_document_parser"
)

//go:embed parser.wasm
var wasmFS embed.FS
var parserSlots = make(chan struct{}, 2)

// parserRuntime / parserCompiled are initialized once per process. The embedded
// WASM is immutable, so its wazero compilation is reusable; each Parse still
// instantiates a fresh module instance with its own linear memory and stdin/stdout,
// preserving per-parse isolation. Recompiling on every call was the documented
// W16 E-19 bottleneck: a ~6.2MB module JIT-compiled per parse in-process.
var (
	parserRuntimeOnce sync.Once
	parserRuntime     wazero.Runtime
	parserCompiled    wazero.CompiledModule
	parserInitErr     error
)

// ensureParserModule compiles the embedded parser.wasm once and returns the
// reusable compiled module. The forbidden-import guard runs at compile time.
func ensureParserModule(ctx context.Context) (wazero.CompiledModule, error) {
	parserRuntimeOnce.Do(func() {
		config := wazero.NewRuntimeConfig().WithMemoryLimitPages(4096).WithCloseOnContextDone(true)
		parserRuntime = wazero.NewRuntimeWithConfig(ctx, config)
		if _, err := wasi_snapshot_preview1.Instantiate(ctx, parserRuntime); err != nil {
			parserInitErr = errors.New("WASI host unavailable")
			return
		}
		module, err := wasmFS.ReadFile("parser.wasm")
		if err != nil {
			parserInitErr = errors.New("parser module unavailable")
			return
		}
		compiled, err := parserRuntime.CompileModule(ctx, module)
		if err != nil {
			parserInitErr = errors.New("parser module could not be compiled")
			return
		}
		for _, fn := range compiled.ImportedFunctions() {
			moduleName, name, _ := fn.Import()
			if strings.Contains(strings.ToLower(moduleName+"/"+name), "sock") || strings.Contains(strings.ToLower(moduleName+"/"+name), "network") {
				parserInitErr = errors.New("parser module requested a forbidden network import")
				return
			}
		}
		parserCompiled = compiled
	})
	return parserCompiled, parserInitErr
}

type Request struct {
	Name string `json:"name"`
	Data []byte `json:"data"`
}

type Result struct {
	ParserVersion  string `json:"parser_version,omitempty"`
	Text           string `json:"text"`
	Pages          *int   `json:"pages,omitempty"`
	PageBasis      string `json:"page_basis,omitempty"`
	Rows           *int   `json:"rows,omitempty"`
	ExtractedChars int    `json:"extracted_chars"`
	InjectedChars  int    `json:"injected_chars"`
	TruncatedFrom  *int   `json:"truncated_from,omitempty"`
	TruncatedTo    *int   `json:"truncated_to,omitempty"`
	ErrorCode      string `json:"error,omitempty"`
}

type limitedBuffer struct {
	bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.Len()+len(p) > b.max {
		return 0, errors.New("parser output limit exceeded")
	}
	return b.Buffer.Write(p)
}

// Parse starts the platform-specific isolated WASI parser. Neither the parent nor the
// parser exposes a host path or network access to the WASI module.
func Parse(ctx context.Context, name string, data []byte) (Result, error) {
	if len(data) == 0 || len(data) > maxBytes {
		return Result{}, errors.New("document size outside parser limit")
	}
	if runtime.GOOS != "windows" && runtime.GOOS != "linux" {
		return Result{}, errors.New("document parser sandbox is unsupported on this operating system")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	select {
	case parserSlots <- struct{}{}:
		defer func() { <-parserSlots }()
	case <-ctx.Done():
		return Result{}, errors.New("document parser capacity timeout")
	}
	payload, err := json.Marshal(Request{Name: name, Data: data})
	if err != nil {
		return Result{}, errors.New("document parser request could not be encoded")
	}
	var output []byte
	if runtime.GOOS == "linux" {
		output, err = parseWithLinuxService(ctx, payload)
	} else {
		output, err = parseWithWindowsWorker(ctx, payload)
	}
	if err != nil {
		return Result{}, err
	}
	return parseReceipt(output)
}

func parseWithWindowsWorker(ctx context.Context, payload []byte) ([]byte, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, errors.New("document parser worker is unavailable")
	}
	cmd := exec.CommandContext(ctx, exe, workerArg)
	cmd.Env = []string{}
	configureParserCommand(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, errors.New("document parser worker is unavailable")
	}
	var stdout limitedBuffer
	var stderr limitedBuffer
	stdout.max = maxOutput
	stderr.max = 4096
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return nil, errors.New("document parser worker is unavailable")
	}
	limit, err := limitParserProcess(cmd.Process)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, errors.New("document parser resource limit could not be enforced")
	}
	defer limit.Close()
	if _, err := stdin.Write(payload); err != nil {
		_ = stdin.Close()
		_ = cmd.Wait()
		return nil, errors.New("document parser worker did not accept the file")
	}
	if err := stdin.Close(); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, errors.New("document parser worker did not accept the file")
	}
	if err := cmd.Wait(); err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return nil, errors.New("document parser exceeded its 30 second limit")
		}
		return nil, fmt.Errorf("document parser worker failed: %s", strings.TrimSpace(stderr.String()))
	}
	return stdout.Bytes(), nil
}

func parseReceipt(output []byte) (Result, error) {
	var result Result
	if err := json.Unmarshal(output, &result); err != nil {
		return Result{}, errors.New("document parser returned an invalid receipt")
	}
	if result.ErrorCode != "" {
		return result, fmt.Errorf("document rejected: %s", result.ErrorCode)
	}
	return result, nil
}

// RunWorker is the hidden Windows subprocess entry. Linux refuses this path and runs
// the WASI guest directly inside its memory-limited parser container.
func RunWorker() error {
	input, err := io.ReadAll(io.LimitReader(os.Stdin, maxBytes*2))
	if err != nil || len(input) == 0 || len(input) > maxBytes*2 {
		return errors.New("invalid parser input")
	}
	if err := setParserWorkerMemoryLimit(); err != nil {
		return errors.New("parser worker memory limit unavailable")
	}
	output, err := runWASI(input)
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(output)
	return err
}

func runWASI(input []byte) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return runWASIContext(ctx, input)
}

func runWASIContext(ctx context.Context, input []byte) ([]byte, error) {
	compiled, err := ensureParserModule(ctx)
	if err != nil {
		return nil, err
	}
	var output limitedBuffer
	output.max = maxOutput
	mod, err := parserRuntime.InstantiateModule(parserWASIModuleContext(ctx), compiled, wazero.NewModuleConfig().WithStdin(bytes.NewReader(input)).WithStdout(&output).WithStderr(io.Discard))
	if err != nil {
		return nil, errors.New("parser module failed")
	}
	// Close only this parse's instance (linear memory, stdin/stdout); the
	// compiled module stays cached and reusable across subsequent parses.
	defer mod.Close(ctx)
	return output.Bytes(), nil
}
