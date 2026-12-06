package archive

import (
	"archive/zip"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestZipSlipAndZipBombBlocked(t *testing.T) {
	root := t.TempDir()
	ctx := context.Background()

	// Create malicious Zip Slip archive
	evilZip := filepath.Join(root, "evil.zip")
	f, err := os.Create(evilZip)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, _ := zw.Create("../escaped.txt")
	_, _ = w.Write([]byte("pwned"))
	_ = zw.Close()
	_ = f.Close()

	if _, err := ExtractZip(ctx, root, "/evil.zip", "/out", false, ExtractLimits{}, nil); !errors.Is(err, ErrZipSlip) {
		t.Fatalf("expected ErrZipSlip, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(root), "escaped.txt")); err == nil {
		t.Fatalf("Zip Slip wrote file outside sandbox!")
	}

	// Create Zip Bomb exceeding MaxTotalBytes
	bombZip := filepath.Join(root, "bomb.zip")
	bf, _ := os.Create(bombZip)
	bzw := zip.NewWriter(bf)
	bw, _ := bzw.Create("huge.txt")
	_, _ = bw.Write([]byte(strings.Repeat("A", 4096)))
	_ = bzw.Close()
	_ = bf.Close()

	if _, err := ExtractZip(ctx, root, "/bomb.zip", "/out2", false, ExtractLimits{MaxTotalBytes: 512, MaxFiles: 10}, nil); !errors.Is(err, ErrZipBombSize) {
		t.Fatalf("expected ErrZipBombSize, got %v", err)
	}
}

func TestCompressAndExtractRoundTrip(t *testing.T) {
	root := t.TempDir()
	ctx := context.Background()

	_ = os.MkdirAll(filepath.Join(root, "src", "sub"), 0o755)
	_ = os.WriteFile(filepath.Join(root, "src", "a.txt"), []byte("alpha"), 0o644)
	_ = os.WriteFile(filepath.Join(root, "src", "sub", "b.txt"), []byte("beta"), 0o644)

	outZip, err := CompressToZip(ctx, root, []string{"/src"}, "/", "bundle.zip", false, nil)
	if err != nil {
		t.Fatalf("compress failed: %v", err)
	}
	if outZip != "/bundle.zip" {
		t.Fatalf("unexpected outZip: %s", outZip)
	}

	cnt, err := ExtractZip(ctx, root, "/bundle.zip", "/extracted", false, ExtractLimits{MaxTotalBytes: 10 * 1024 * 1024, MaxFiles: 100}, nil)
	if err != nil {
		t.Fatalf("extract failed: %v", err)
	}
	if cnt != 2 {
		t.Fatalf("expected 2 extracted files, got %d", cnt)
	}
	raw, err := os.ReadFile(filepath.Join(root, "extracted", "src", "sub", "b.txt"))
	if err != nil || string(raw) != "beta" {
		t.Fatalf("round-trip content mismatch: err=%v raw=%q", err, string(raw))
	}
}
