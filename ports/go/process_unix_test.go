//go:build unix

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// awaitFakeChildEnd: on Unix the pipe grace ends with a kill of the agent's process group, so the child the fake
// agent left behind must die without being released; a gone marker would mean it outlived the kill.
func awaitFakeChildEnd(t *testing.T, release string) {
	t.Helper()
	text, err := os.ReadFile(release + pidSuffix)
	if err != nil {
		t.Fatalf("the fake agent did not record its child: %v", err)
	}
	pid, err := strconv.Atoi(string(text))
	if err != nil {
		t.Fatalf("child pid %q: %v", text, err)
	}
	for deadline := time.Now().Add(fakeGoneWait); processAlive(pid); time.Sleep(fakePollTime) {
		if fileExists(release+goneSuffix) || time.Now().After(deadline) {
			t.Fatalf("the fake agent's child %d outlived the kill of its process group", pid)
		}
	}
}

// processAlive: a zombie has already died; only the wait of its new parent (init, a container's PID 1) is missing.
func processAlive(pid int) bool {
	if syscall.Kill(pid, 0) != nil {
		return false
	}
	out, err := exec.Command("ps", "-o", "stat=", "-p", strconv.Itoa(pid)).Output()
	return err == nil && !strings.HasPrefix(strings.TrimSpace(string(out)), "Z")
}

func TestFindOnPathSkipsFilesThatAreNotExecutable(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(first, "claude"), []byte("notes"), 0o644); err != nil {
		t.Fatal(err)
	}
	want := installFile(t, second, "claude")
	if got := lookBin("claude", first+string(os.PathListSeparator)+second); got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}
