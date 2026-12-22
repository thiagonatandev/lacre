package api

import (
	"net/http"
	"os"
	"strings"
)

var pageHeaders = map[string]string{
	"Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
		"base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	"Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
	"Referrer-Policy":    "no-referrer",
}

// serveStatic serves the files under root, never a directory listing. os.Root
// refuses paths and symbolic links that lead outside of it.
func serveStatic(root *os.Root) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		for name, value := range pageHeaders {
			w.Header().Set(name, value)
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		file, err := root.Open(name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		http.ServeContent(w, r, info.Name(), info.ModTime(), file)
	}
}
