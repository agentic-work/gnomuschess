package main

import (
	"os/exec"
	"strings"
	"testing"
	"time"
)

// awaitFakeChildEnd: on Windows nothing kills a child whose parent has exited, so the released child ends itself.
func awaitFakeChildEnd(t *testing.T, release string) {
	t.Helper()
	for deadline := time.Now().Add(fakeGoneWait); !fileExists(release + goneSuffix); time.Sleep(fakePollTime) {
		if time.Now().After(deadline) {
			t.Fatalf("the fake agent's child had not reported itself gone %v after its release", fakeGoneWait)
		}
	}
}

// startHangingAgent starts the fake agent in hang mode, so only a kill can end it.
func startHangingAgent(t *testing.T) *exec.Cmd {
	t.Helper()
	fakeAgent(t, "hang", "")
	cmd := exec.Command(testBinary(t))
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	return cmd
}

func TestTaskkillComesFromSystemRootOrCWindowsWhenItIsNotAbsolute(t *testing.T) {
	cases := map[string]string{
		`D:\Win`:           `D:\Win\System32\taskkill.exe`,
		`\\host\share\Win`: `\\host\share\Win\System32\taskkill.exe`,
		``:                 `C:\Windows\System32\taskkill.exe`,
		`Windows`:          `C:\Windows\System32\taskkill.exe`,
		`System32\..`:      `C:\Windows\System32\taskkill.exe`,
		`\Windows`:         `C:\Windows\System32\taskkill.exe`,
		`D:Windows`:        `C:\Windows\System32\taskkill.exe`,
	}
	for systemRoot, want := range cases {
		if got := taskkillPath(systemRoot); got != want {
			t.Errorf("taskkillPath(%q) = %q, want %q", systemRoot, got, want)
		}
	}
}

func TestKillProcessTreeKillsTheTree(t *testing.T) {
	cmd := startHangingAgent(t)
	if err := killProcessTree(cmd.Process); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err == nil {
		t.Fatal("the agent exited cleanly instead of being killed")
	}
}

func TestKillProcessTreeKillsTheAgentWhenTaskkillFails(t *testing.T) {
	roots := map[string]string{
		"no System32\\taskkill.exe there": t.TempDir(),
		// taskkill runs from C:\Windows, but inherits the broken SystemRoot and fails.
		"not absolute": `Windows`,
	}
	for name, systemRoot := range roots {
		t.Run(name, func(t *testing.T) {
			cmd := startHangingAgent(t)
			t.Setenv("SystemRoot", systemRoot)
			if err := killProcessTree(cmd.Process); err == nil || !strings.Contains(err.Error(), "taskkill") {
				t.Fatalf("want the taskkill error, got %v", err)
			}
			if err := cmd.Wait(); err == nil {
				t.Fatal("the agent exited cleanly instead of being killed")
			}
		})
	}
}
