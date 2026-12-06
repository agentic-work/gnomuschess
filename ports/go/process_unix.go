//go:build unix

package main

import (
	"io/fs"
	"os/exec"
	"syscall"
)

const nodeExecutable = "node"

func agentBinaryNames(bin string) []string { return []string{bin} }

func isExecutable(info fs.FileInfo) bool { return info.Mode().Perm()&0o111 != 0 }

// killTreeOnCancel starts the agent in its own process group and kills the whole group on cancel:
// CLIs that relaunch themselves as a child would otherwise keep a paid model run going.
func killTreeOnCancel(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
}

// killLeftovers kills what is left of the agent's process group after the agent itself has exited. The group
// outlives its leader while a member holds the pipes; ESRCH, the only failure, means it is already gone.
func killLeftovers(cmd *exec.Cmd) { _ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
