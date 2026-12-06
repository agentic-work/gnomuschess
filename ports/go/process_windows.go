package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
)

const nodeExecutable = "node.exe"

// agentBinaryNames is the lookup order ports/SPEC.md gives for Windows; npm installs most agent CLIs as .cmd shims.
func agentBinaryNames(bin string) []string { return []string{bin + ".exe", bin + ".cmd", bin + ".bat"} }

// isExecutable is true for any file: Windows decides by extension, and only known extensions are looked up.
func isExecutable(fs.FileInfo) bool { return true }

// killTreeOnCancel kills the agent and everything it started on cancel: npm shims run node, which
// starts the native CLI, and that would otherwise keep a paid model run going.
func killTreeOnCancel(cmd *exec.Cmd) {
	cmd.Cancel = func() error { return killProcessTree(cmd.Process) }
}

const windowsRoot = `C:\Windows`

// taskkillPath is taskkill in the system folder, never on PATH. A SystemRoot that is not absolute counts as
// C:\Windows, so a taskkill.exe in the working directory never runs (ports/SPEC.md).
func taskkillPath(systemRoot string) string {
	if !filepath.IsAbs(systemRoot) {
		systemRoot = windowsRoot
	}
	return filepath.Join(systemRoot, "System32", "taskkill.exe")
}

func killProcessTree(p *os.Process) error {
	taskkill := taskkillPath(os.Getenv("SystemRoot"))
	if err := exec.Command(taskkill, "/T", "/F", "/PID", strconv.Itoa(p.Pid)).Run(); err != nil {
		return errors.Join(fmt.Errorf("taskkill: %w", err), p.Kill())
	}
	return nil
}

// killLeftovers does nothing on Windows: once the agent has exited, taskkill /T can no longer find the
// processes it started, and its PID may already belong to another program (ports/SPEC.md).
func killLeftovers(*exec.Cmd) {}
