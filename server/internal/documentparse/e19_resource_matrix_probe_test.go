//go:build windows

package documentparse

// UE-19-2 资源矩阵探针（env 门控，默认跳过）：
//
//	E19_PROBE=1 go test ./internal/documentparse -run TestE19ResourceMatrix -v
//
// 测量口径（只记大小/耗时/内存/结果，不含正文）：
//   - large-docx：接近 20MiB 展开、100 页 DOCX；
//   - boundary：4MiB 展开、100 页、256 条目，30 秒边界；
//   - concurrency：6 路并发经公共 Parse 入口（槽位池=2），记录每路耗时、排队等待、峰值并发与堆内存；
//   - cancel/deadline：取消与短截止上下文必须快速失败，不得挂起。
//
// 输出行形如：E19PROBE case=... elapsed=... peak_mib=... heap_inuse_kb=... status=...

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func e19ProbeEnabled(t *testing.T) {
	t.Helper()
	if os.Getenv("E19_PROBE") == "" {
		t.Skip("set E19_PROBE=1 to run the E-19 resource matrix probe (slow)")
	}
}

func e19BuildDOCX(t *testing.T, expandedDocument int, pages int, extraEntries int) []byte {
	t.Helper()
	prefix := []byte(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>`)
	suffix := []byte(`</w:t></w:r></w:p></w:body></w:document>`)
	var compressed bytes.Buffer
	archive := zip.NewWriter(&compressed)
	base := minimalOPCDOCXFiles(false)
	for _, name := range []string{"[Content_Types].xml", "_rels/.rels"} {
		entry, err := archive.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(base[name])); err != nil {
			t.Fatal(err)
		}
	}
	header := &zip.FileHeader{Name: "word/document.xml", Method: zip.Store}
	document, err := archive.CreateHeader(header)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := document.Write(prefix); err != nil {
		t.Fatal(err)
	}
	chunk := bytes.Repeat([]byte("a"), 1<<20)
	remaining := expandedDocument - len(prefix) - len(suffix)
	for remaining > 0 {
		count := min(remaining, len(chunk))
		if _, err := document.Write(chunk[:count]); err != nil {
			t.Fatal(err)
		}
		remaining -= count
	}
	if _, err := document.Write(suffix); err != nil {
		t.Fatal(err)
	}
	app, err := archive.Create("docProps/app.xml")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.Write([]byte(fmt.Sprintf(
		`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>%d</Pages></Properties>`, pages))); err != nil {
		t.Fatal(err)
	}
	for index := 0; index < extraEntries; index++ {
		entry, err := archive.Create(fmt.Sprintf("customXml/item-%d.xml", index))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte("<item/>")); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return compressed.Bytes()
}

// e19RunWorkerDirect 直接拉起 worker 子进程，采集 Job 峰值内存。
func e19RunWorkerDirect(t *testing.T, payload []byte) (status string, elapsed time.Duration, peakBytes uintptr, outputLen int, stderr string) {
	t.Helper()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(executable, workerArg)
	cmd.Stdin = bytes.NewReader(payload)
	var stdout, stderrBuf bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderrBuf
	started := time.Now()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	limit, err := limitParserProcess(cmd.Process)
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		t.Fatalf("assign 256 MiB job limit: %v", err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	waitErr := <-done
	elapsed = time.Since(started)
	var usage windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	queryErr := windows.QueryInformationJobObject(limit.job, 9, uintptr(unsafe.Pointer(&usage)), uint32(unsafe.Sizeof(usage)), nil)
	limit.Close()
	if waitErr != nil {
		status = "error:" + waitErr.Error()
	} else {
		status = "ok"
	}
	if queryErr != nil {
		t.Logf("job query error: %v", queryErr)
	}
	return status, elapsed, usage.PeakProcessMemoryUsed, stdout.Len(), stderrBuf.String()
}

func TestE19ResourceMatrixLargeDOCX(t *testing.T) {
	e19ProbeEnabled(t)
	// 接近 20MiB 输入上限（19.5MiB 展开、100 页）；document.xml 32MiB 上限内。
	fixture := e19BuildDOCX(t, int(19.5*float64(1<<20)), 100, 0)
	payload, err := json.Marshal(Request{Name: "e19-large.docx", Data: fixture})
	if err != nil {
		t.Fatal(err)
	}
	status, elapsed, peak, outputLen, stderr := e19RunWorkerDirect(t, payload)
	t.Logf("E19PROBE case=large-docx expanded_mib=19.5 pages=100 archive_bytes=%d elapsed=%s peak_mib=%.1f status=%s output_bytes=%d stderr=%q",
		len(fixture), elapsed.Round(time.Millisecond), float64(peak)/(1<<20), status, outputLen, truncateProbe(stderr))
}

func TestE19ResourceMatrixBoundary(t *testing.T) {
	e19ProbeEnabled(t)
	// 4MiB 展开、100 页、256 条目（条目上限边界）。
	fixture := e19BuildDOCX(t, 4<<20, 100, 252)
	payload, err := json.Marshal(Request{Name: "e19-boundary.docx", Data: fixture})
	if err != nil {
		t.Fatal(err)
	}
	status, elapsed, peak, outputLen, stderr := e19RunWorkerDirect(t, payload)
	t.Logf("E19PROBE case=boundary expanded_mib=4 pages=100 entries=256 archive_bytes=%d elapsed=%s peak_mib=%.1f status=%s output_bytes=%d stderr=%q",
		len(fixture), elapsed.Round(time.Millisecond), float64(peak)/(1<<20), status, outputLen, truncateProbe(stderr))
}

func TestE19ResourceMatrixConcurrency(t *testing.T) {
	e19ProbeEnabled(t)
	fixture := e19BuildDOCX(t, 64<<10, 1, 0)

	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)

	var active int32
	var peakActive int32
	var wg sync.WaitGroup
	results := make([]string, 6)
	elapses := make([]time.Duration, 6)
	for index := 0; index < 6; index++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			now := time.Now()
			cur := atomic.AddInt32(&active, 1)
			for {
				p := atomic.LoadInt32(&peakActive)
				if cur <= p || atomic.CompareAndSwapInt32(&peakActive, p, cur) {
					break
				}
			}
			defer atomic.AddInt32(&active, -1)
			_, err := Parse(context.Background(), "e19-concurrent.docx", fixture)
			elapses[i] = time.Since(now)
			if err == nil {
				results[i] = "ok"
			} else {
				results[i] = "error:" + err.Error()
			}
		}(index)
	}
	wg.Wait()
	runtime.ReadMemStats(&after)

	var total time.Duration
	maxElapsed := time.Duration(0)
	for i, e := range elapses {
		total += e
		if e > maxElapsed {
			maxElapsed = e
		}
		t.Logf("E19PROBE case=concurrency worker=%d status=%s elapsed=%s", i, results[i], e.Round(time.Millisecond))
	}
	t.Logf("E19PROBE case=concurrency workers=6 slot_pool=2 peak_active=%d avg_elapsed=%s max_elapsed=%s heap_inuse_before_kb=%d heap_inuse_after_kb=%d",
		atomic.LoadInt32(&peakActive), (total / 6).Round(time.Millisecond), maxElapsed.Round(time.Millisecond),
		before.HeapInuse/1024, after.HeapInuse/1024)
}

func TestE19ResourceMatrixCancelAndDeadline(t *testing.T) {
	e19ProbeEnabled(t)
	fixture := e19BuildDOCX(t, 64<<10, 1, 0)

	// 已取消上下文：应快速失败，不得挂起。
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	start := time.Now()
	_, err := Parse(canceledCtx, "e19-cancel.docx", fixture)
	cancelElapsed := time.Since(start)
	t.Logf("E19PROBE case=cancel elapsed=%s err=%v", cancelElapsed.Round(time.Millisecond), err)

	// 100ms 短截止：应在截止后快速失败。
	deadlineCtx, dead := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer dead()
	start = time.Now()
	_, err = Parse(deadlineCtx, "e19-deadline.docx", fixture)
	deadlineElapsed := time.Since(start)
	t.Logf("E19PROBE case=deadline elapsed=%s err=%v", deadlineElapsed.Round(time.Millisecond), err)
}
