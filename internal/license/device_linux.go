//go:build linux

package license

import (
	"os"
	"strings"
)

func hardwareID(baseDir string) (hw string, kind string, err error) {
	if id := linuxMachineID(); id != "" {
		return id, "hardware", nil
	}
	return loadOrCreateFallback(baseDir)
}

// linuxMachineID reads the systemd machine ID, falling back to the older
// D-Bus location on systems that only carry that one.
func linuxMachineID() string {
	for _, path := range []string{"/etc/machine-id", "/var/lib/dbus/machine-id"} {
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		if id := strings.TrimSpace(string(b)); id != "" {
			return id
		}
	}
	return ""
}
