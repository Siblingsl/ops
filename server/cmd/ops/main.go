package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"golang.org/x/term"

	"ops/internal/app"
	"ops/internal/config"
	"ops/internal/db"
	"ops/internal/documentparse"
	"ops/internal/mock"
	"ops/internal/platformfmt"
)

func main() {
	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	var err error
	switch cmd {
	case "serve":
		err = serve()
	case "migrate":
		err = migrate()
	case "reset-password":
		err = resetPassword()
	case "grant-admin":
		err = setAdmin(true)
	case "revoke-admin":
		err = setAdmin(false)
	case "version":
		fmt.Println(app.Version)
	case "check-formats":
		err = checkFormats()
	case "verify":
		err = verifyCommand()
	case "export":
		err = exportCommand()
	case "registry":
		err = registryCommand()
	case "parse-service":
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		err = documentparse.ServeParser(ctx)
	case "__agent_document_parser":
		err = documentparse.RunWorker()
	default:
		fmt.Fprintf(os.Stderr, "用法：ops [serve|migrate|reset-password <username>|grant-admin <username>|revoke-admin <username>|check-formats|verify|export|registry export|version]\n")
		os.Exit(exitParam)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "错误：", err)
		os.Exit(cliExitCode(err))
	}
}

func migrate() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	if err := db.Migrate(cfg.DatabaseURL); err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	srv, err := app.New(cfg, pool)
	if err != nil {
		return err
	}
	return srv.EnsurePermanentAdmin(ctx)
}

// checkFormats prints the read-only D-048 consistency report (08 文档 DEV-048-09) and changes nothing.
func checkFormats() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	return app.CheckFormats(ctx, pool)
}

func serve() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	if err := db.Migrate(cfg.DatabaseURL); err != nil {
		return fmt.Errorf("数据库迁移失败：%w", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	srv, err := app.New(cfg, pool)
	if err != nil {
		return err
	}
	if err := srv.EnsurePermanentAdmin(ctx); err != nil {
		return fmt.Errorf("初始化永久超级管理员失败：%w", err)
	}
	// REF41 A6/A7：内置角色/模板对所有既有工作区回填；不随 cfg.Dev 关闭。
	if err := srv.SeedWorkspaceBuiltins(ctx); err != nil {
		slog.Warn("补齐工作区内置角色/模板失败", "err", err)
	}
	// D-160：OPS_AGENT_WORKBENCH_FEATURES 逗号列表仅作缺失键种子，之后以超管 DB 为准。
	srv.SeedAgentFeaturesFromEnv(ctx)
	// D-160：OPS_DESKTOP_AI_ENABLED=true 同样只作缺失键种子；之后以超管 DB 为准。
	srv.SeedDesktopAIFromConfig(ctx)
	// 16 文档第 3.7 节：工具目录自检失败时服务拒绝启动。
	if err := srv.VerifyAgentCatalog(); err != nil {
		return err
	}
	// 16 文档第 6.8 节第 2 项：上次服务中断的 queued/running 运行改为 failed(interrupted)。
	if err := srv.RecoverAgentRunsOnBoot(ctx); err != nil {
		slog.Warn("恢复中断的智能体运行失败", "err", err)
	}
	if cfg.Dev {
		go serveMock(cfg.MockListen)
		if err := srv.SeedDevModel(ctx); err != nil {
			slog.Warn("添加本地模拟模型失败", "err", err)
		}
		slog.Warn("开发模式：微信接口和模型都使用本地模拟服务器", "mock", "http://"+cfg.MockListen, "drafts", "http://"+cfg.MockListen+"/mock/drafts")
	}
	go srv.RunJobs(ctx)
	hs := srv.HTTPServer(cfg.Listen)
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = hs.Shutdown(sctx)
	}()
	slog.Info("服务已启动", "listen", cfg.Listen, "version", app.Version, "dev", cfg.Dev)
	if err := hs.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func serveMock(addr string) {
	wx := mock.NewWechat()
	llm := &mock.LLM{Delay: 25 * time.Millisecond}
	mux := http.NewServeMux()
	mux.Handle("/v1/", llm.Handler())
	mux.Handle("/robots.txt", mock.HotHandler())
	mux.Handle("/mock/hot/", mock.HotHandler())
	mux.Handle("/mock/page/", mock.HotHandler())
	mux.Handle("/", wx.Handler())
	if err := http.ListenAndServe(addr, mux); err != nil {
		slog.Error("模拟服务器启动失败", "err", err)
	}
}

func readPassword(prompt string) (string, error) {
	fmt.Print(prompt)
	if term.IsTerminal(int(os.Stdin.Fd())) {
		b, err := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Println()
		return string(b), err
	}
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	return strings.TrimRight(line, "\r\n"), err
}

// resetPassword is the only way to recover a forgotten password (FR-M1-08); it never takes the password as an argument.
func resetPassword() error {
	if len(os.Args) < 3 || strings.TrimSpace(os.Args[2]) == "" {
		return errors.New("用法：ops reset-password <username>")
	}
	username := strings.TrimSpace(os.Args[2])
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	srv, err := app.New(cfg, pool)
	if err != nil {
		return err
	}
	p1, err := readPassword("新密码（至少 12 位）：")
	if err != nil {
		return err
	}
	p2, err := readPassword("再次输入：")
	if err != nil {
		return err
	}
	if p1 != p2 {
		return errors.New("两次输入不一致")
	}
	name, err := app.ResetPassword(ctx, srv, username, p1)
	if err != nil {
		return err
	}
	fmt.Printf("用户 %s 的密码已重置，所有已登录的会话都已退出。\n", name)
	return nil
}

func setAdmin(grant bool) error {
	if len(os.Args) < 3 || strings.TrimSpace(os.Args[2]) == "" {
		if grant {
			return errors.New("用法：ops grant-admin <username>")
		}
		return errors.New("用法：ops revoke-admin <username>")
	}
	username := strings.TrimSpace(os.Args[2])
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	srv, err := app.New(cfg, pool)
	if err != nil {
		return err
	}
	name, err := app.SetSystemAdmin(ctx, srv, username, grant)
	if err != nil {
		return err
	}
	if grant {
		fmt.Printf("用户 %s 已授予系统超级管理员。\n", name)
	} else {
		fmt.Printf("用户 %s 已撤销系统超级管理员。\n", name)
	}
	return nil
}

// registryCommand 输出平台与形态注册表的确定性 JSON（D-232），供黄金文件与共享层生成使用。
func registryCommand() error {
	if len(os.Args) < 3 || os.Args[2] != "export" {
		return errors.New("用法：ops registry export")
	}
	_, err := os.Stdout.Write(platformfmt.ExportJSON())
	return err
}

// CI trigger smoke check on public repository; runtime behavior unchanged.
