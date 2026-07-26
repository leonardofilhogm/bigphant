//go:build windows

package license

import (
	"os/exec"
	"regexp"
	"strings"
)

var reMachineGUID = regexp.MustCompile(`MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)`)

func hardwareID(baseDir string) (hw string, kind string, err error) {
	if id := windowsMachineGUID(); id != "" {
		return id, "hardware", nil
	}
	return loadOrCreateFallback(baseDir)
}

// windowsMachineGUID reads the per-install MachineGuid Windows generates at
// setup time; it is world-readable and stable across reboots/reinstalls of
// the app, unlike volume serial numbers which change on reformat.
func windowsMachineGUID() string {
	out, err := exec.Command("reg", "query", `HKLM\SOFTWARE\Microsoft\Cryptography`, "/v", "MachineGuid").Output()
	if err != nil {
		return ""
	}
	m := reMachineGUID.FindStringSubmatch(string(out))
	if len(m) < 2 {
		return ""
	}
	return strings.TrimSpace(m[1])
}
