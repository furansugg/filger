package auth_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/filger/filger/internal/auth"
	"github.com/filger/filger/internal/db"
)

func TestArgon2AndRateLimiter(t *testing.T) {
	hash, err := auth.HashPassword("SuperSecret123!")
	if err != nil {
		t.Fatalf("hash failed: %v", err)
	}
	ok, err := auth.VerifyPassword("SuperSecret123!", hash)
	if err != nil || !ok {
		t.Fatalf("verify valid failed: ok=%v err=%v", ok, err)
	}
	ok, _ = auth.VerifyPassword("WrongPass", hash)
	if ok {
		t.Fatalf("wrong password verified as true")
	}

	rl := auth.NewRateLimiter(3, time.Minute)
	for i := 0; i < 3; i++ {
		if allow, _ := rl.Allow("1.2.3.4"); !allow {
			t.Fatalf("attempt %d should be allowed", i)
		}
		rl.RecordFailure("1.2.3.4")
	}
	if allow, _ := rl.Allow("1.2.3.4"); allow {
		t.Fatalf("4th attempt should be rate-limited")
	}
	rl.Reset("1.2.3.4")
	if allow, _ := rl.Allow("1.2.3.4"); !allow {
		t.Fatalf("attempt after reset should be allowed")
	}
}

func TestRBACLongestPrefixAndReadOnlyMount(t *testing.T) {
	ctx := context.Background()
	database, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()

	svc := auth.NewService(database.DB, 24)
	admin, err := svc.InitialSetup(ctx, "admin", "Admin", "AdminPass123!")
	if err != nil {
		t.Fatal(err)
	}
	user, err := svc.CreateUser(ctx, "dina", "Dina", "UserPass123!", "user")
	if err != nil {
		t.Fatal(err)
	}

	rwRoot := t.TempDir()
	roRoot := t.TempDir()
	mRW, err := svc.CreateMount(ctx, "media", "Media", rwRoot, false, false)
	if err != nil {
		t.Fatal(err)
	}
	mRO, err := svc.CreateMount(ctx, "archive", "Archive RO", roRoot, true, false)
	if err != nil {
		t.Fatal(err)
	}

	// Deny-by-default for regular user
	ps, err := svc.ResolvePermissions(ctx, user, mRW, "/movies")
	if err != nil || ps.Read || ps.Write {
		t.Fatalf("expected deny-by-default, got %+v err=%v", ps, err)
	}

	// Grant read on "/", read+write on "/projects", deny on "/projects/secret"
	_, _ = svc.UpsertPermission(ctx, auth.PermissionRule{UserID: user.ID, MountID: mRW.ID, Subpath: "/", CanRead: true})
	_, _ = svc.UpsertPermission(ctx, auth.PermissionRule{UserID: user.ID, MountID: mRW.ID, Subpath: "/projects", CanRead: true, CanWrite: true, CanShare: true})
	_, _ = svc.UpsertPermission(ctx, auth.PermissionRule{UserID: user.ID, MountID: mRW.ID, Subpath: "/projects/secret", CanRead: false})

	p1, _ := svc.ResolvePermissions(ctx, user, mRW, "/movies/demo.mp4")
	if !p1.Read || p1.Write {
		t.Fatalf("expected read-only on /movies, got %+v", p1)
	}
	p2, _ := svc.ResolvePermissions(ctx, user, mRW, "/projects/app/main.go")
	if !p2.Read || !p2.Write || !p2.Share || p2.Delete {
		t.Fatalf("expected read+write+share on /projects/app, got %+v", p2)
	}
	p3, _ := svc.ResolvePermissions(ctx, user, mRW, "/projects/secret/keys.txt")
	if p3.Read || p3.Write {
		t.Fatalf("expected explicit deny on /projects/secret, got %+v", p3)
	}

	// Read-only mount blocks write/delete even for admin
	adminRO, _ := svc.ResolvePermissions(ctx, admin, mRO, "/anything")
	if !adminRO.Read || adminRO.Write || adminRO.Delete || adminRO.Extract {
		t.Fatalf("read-only mount must strip write/delete/extract even for admin: %+v", adminRO)
	}
}
