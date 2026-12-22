package api

import (
	"regexp"
	"strconv"
	"strings"
)

// userAgent is all that is kept from the User-Agent header.
type userAgent struct {
	browser string
	major   *int
	os      string
}

// Order matters: most browsers also claim to be Chrome or Safari.
var browserPatterns = []struct {
	name    string
	pattern *regexp.Regexp
}{
	{"edge", regexp.MustCompile(`\bEdg(?:A|iOS)?/(\d{1,4})\b`)},
	{"opera", regexp.MustCompile(`\bOPR/(\d{1,4})\b`)},
	{"samsung", regexp.MustCompile(`\bSamsungBrowser/(\d{1,4})\b`)},
	{"firefox", regexp.MustCompile(`\b(?:Firefox|FxiOS)/(\d{1,4})\b`)},
	{"chrome", regexp.MustCompile(`\b(?:Headless)?(?:Chrome|CriOS)/(\d{1,4})\b`)},
	{"safari", regexp.MustCompile(`\bVersion/(\d{1,4})\b.* Safari/`)},
}

// Order matters: Android also claims to be Linux.
var systemMarks = []struct{ mark, name string }{
	{"Android", "android"},
	{"iPhone", "ios"},
	{"iPad", "ios"},
	{"Windows NT", "windows"},
	{"CrOS", "chromeos"},
	{"Macintosh", "macos"},
	{"Linux", "linux"},
}

func parseUserAgent(header string) userAgent {
	ua := userAgent{browser: "other", os: "other"}
	for _, b := range browserPatterns {
		if match := b.pattern.FindStringSubmatch(header); match != nil {
			ua.browser = b.name
			if major, err := strconv.Atoi(match[1]); err == nil {
				ua.major = &major
			}
			break
		}
	}
	for _, s := range systemMarks {
		if strings.Contains(header, s.mark) {
			ua.os = s.name
			break
		}
	}
	return ua
}
