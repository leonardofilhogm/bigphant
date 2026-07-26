package update

import "testing"

func TestIsNewer(t *testing.T) {
	cases := []struct {
		name    string
		latest  string
		current string
		want    bool
	}{
		{"newer patch", "0.5.1", "0.5.0", true},
		{"newer minor", "0.6.0", "0.5.9", true},
		{"newer major", "1.0.0", "0.9.9", true},
		{"same version", "0.5.0", "0.5.0", false},
		{"older version", "0.4.0", "0.5.0", false},
		{"leading v tolerated", "v0.6.0", "0.5.0", true},
		{"release outranks prerelease of same triple", "0.6.0", "0.6.0-rc.1", true},
		{"prerelease does not outrank release of same triple", "0.6.0-rc.1", "0.6.0", false},
		{"newer prerelease of same triple (lexical)", "0.6.0-rc.2", "0.6.0-rc.1", true},
		{"dev current, real latest", "0.6.0", "0.0.0-dev", true},
		{"release outranks dev prerelease of same triple", "0.0.0", "0.0.0-dev", true},
		{"garbage latest fails closed", "not-a-version", "0.5.0", false},
		{"garbage current fails closed", "0.6.0", "not-a-version", false},
		{"empty latest fails closed", "", "0.5.0", false},
		{"two-part version fails closed", "0.5", "0.4.0", false},
		{"non-numeric component fails closed", "0.x.0", "0.4.0", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsNewer(tc.latest, tc.current); got != tc.want {
				t.Errorf("IsNewer(%q, %q) = %v, want %v", tc.latest, tc.current, got, tc.want)
			}
		})
	}
}
