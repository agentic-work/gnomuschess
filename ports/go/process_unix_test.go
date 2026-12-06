//go:build unix

package main

import (
	"os"
	"path/filepath"
	"testing"
)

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
