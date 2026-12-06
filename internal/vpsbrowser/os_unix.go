//go:build unix

package vpsbrowser

import "os"

func isRunningAsRoot() bool {
	return os.Geteuid() == 0
}
