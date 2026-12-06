//go:build !unix

package vpsbrowser

func isRunningAsRoot() bool {
	return false
}
