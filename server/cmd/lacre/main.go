// Command lacre runs the LACRE v1 API server.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	stdlog "log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/thiagonatandev/lacre/server/internal/api"
)

const (
	cleanupInterval = 10 * time.Minute
	shutdownTimeout = 15 * time.Second
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	if err := run(log); err != nil {
		log.Error("server failed", "cause", err.Error())
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		return errors.New("DATABASE_URL is required")
	}
	addr := os.Getenv("ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		stop()
		return fmt.Errorf("open database: %w", err)
	}
	defer pool.Close()
	// Runs before pool.Close, which waits for the cleanup to release its
	// connection.
	defer stop()

	go cleanUp(ctx, pool, log)

	// Without STATIC_DIR only the API is served.
	var static *os.Root
	if dir := os.Getenv("STATIC_DIR"); dir != "" {
		if static, err = os.OpenRoot(dir); err != nil {
			return fmt.Errorf("open STATIC_DIR: %w", err)
		}
		defer static.Close()
	}

	server := &http.Server{
		Addr:              addr,
		Handler:           api.NewHandler(pool, log, static),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      45 * time.Second, // Counted from the end of the headers, so it includes the upload.
		IdleTimeout:       60 * time.Second,
		// net/http writes client IPs to this log.
		ErrorLog: stdlog.New(io.Discard, "", 0),
	}
	failed := make(chan error, 1)
	go func() { failed <- server.ListenAndServe() }()
	log.Info("server started", "addr", addr)

	select {
	case err := <-failed:
		return fmt.Errorf("serve: %w", err)
	case <-ctx.Done():
	}
	stop() // A second signal now kills the process.

	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		return fmt.Errorf("shut down: %w", err)
	}
	log.Info("server stopped")
	return nil
}

func cleanUp(ctx context.Context, pool *pgxpool.Pool, log *slog.Logger) {
	ticker := time.NewTicker(cleanupInterval)
	defer ticker.Stop()
	for {
		err := errors.Join(api.DeleteOldSessions(ctx, pool), api.DeleteOldMeasurements(ctx, pool))
		if err != nil && ctx.Err() == nil {
			log.Error("cleanup failed", "cause", err.Error())
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
