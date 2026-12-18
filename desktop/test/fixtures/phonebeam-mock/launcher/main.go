// 夹具，不是真机；不得用于真机验收。
//
// phonebeam-mock.exe：供 Node 22 下的 phonebeam 客户端裸 spawn 的启动垫片。
// Windows 的 .cmd 垫片只能由 shell 启动，Node 22 直接 spawn 会 EINVAL；
// 本启动器把参数原样转交给同目录上级的 phonebeam-mock.cjs（由 node 执行）。
package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
)

func main() {
	exe, err := os.Executable()
	if err != nil {
		os.Exit(1)
	}
	script := filepath.Join(filepath.Dir(exe), "phonebeam-mock.cjs")
	args := append([]string{script}, os.Args[1:]...)
	cmd := exec.Command("node", args...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Env = os.Environ()
	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			os.Exit(exitErr.ExitCode())
		}
		os.Exit(1)
	}
}