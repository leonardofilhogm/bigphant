package update

import (
	"strconv"
	"strings"
)

// parsedVersion is a numeric major.minor.patch triple plus an optional
// prerelease tag, e.g. "0.6.0-beta.1" -> {0, 6, 0, "beta.1"}.
type parsedVersion struct {
	major, minor, patch int
	prerelease          string
}

func parseSemver(v string) (parsedVersion, bool) {
	v = strings.TrimSpace(v)
	v = strings.TrimPrefix(v, "v")

	core := v
	var prerelease string
	if i := strings.IndexByte(v, '-'); i >= 0 {
		core = v[:i]
		prerelease = v[i+1:]
	}

	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return parsedVersion{}, false
	}
	nums := make([]int, 3)
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return parsedVersion{}, false
		}
		nums[i] = n
	}
	return parsedVersion{major: nums[0], minor: nums[1], patch: nums[2], prerelease: prerelease}, true
}

// IsNewer reports whether latest is a newer release than current. Numeric
// major/minor/patch are compared first; when the triple matches, a release
// outranks a prerelease of the same triple. Anything unparseable is treated
// as NOT newer — fail closed so the app never nags on a garbage version
// string (docs/specs/update-check.md §4.2).
func IsNewer(latest, current string) bool {
	l, ok := parseSemver(latest)
	if !ok {
		return false
	}
	c, ok := parseSemver(current)
	if !ok {
		return false
	}

	if l.major != c.major {
		return l.major > c.major
	}
	if l.minor != c.minor {
		return l.minor > c.minor
	}
	if l.patch != c.patch {
		return l.patch > c.patch
	}

	// Same major.minor.patch: a release (no prerelease suffix) outranks a
	// prerelease of that same triple.
	if l.prerelease == c.prerelease {
		return false
	}
	if l.prerelease == "" {
		return true
	}
	if c.prerelease == "" {
		return false
	}
	// Both are prereleases of the same triple — lexical order is a reasonable
	// tiebreak (covers the common "rc.1" < "rc.2" case).
	return l.prerelease > c.prerelease
}
