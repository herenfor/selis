import { Component, useState, type ReactNode } from "react";
import { APP_VERSION } from "../config/appVersion";
import { APP_EDITION } from "../config/edition";
import { copyAppDiagnostics } from "../platform/appDiagnostics";
import { useUiText } from "./localization/UiLanguageProvider";

interface RecoveryActions {
  onRetry?: () => void;
  onReset: () => void;
  onBackToShelf?: () => void;
}

function RecoveryPage({ onRetry, onReset, onBackToShelf }: RecoveryActions) {
  const { t } = useUiText();
  const [status, setStatus] = useState<"copied" | "manual" | null>(null);
  // Deliberately exclude the thrown message/stack: either may contain book text or paths.
  const report = JSON.stringify({ version: APP_VERSION, edition: APP_EDITION, renderFailure: onBackToShelf ? "reader" : "app" });
  async function copy() {
    if (await copyAppDiagnostics() !== "copied") {
      try { await navigator.clipboard.writeText(report); } catch { setStatus("manual"); return; }
    }
    setStatus("copied");
  }
  return (
    <section className="startup-failure render-failure" role="alert">
      <h1>{t("startup.renderFailure")}</h1>
      <button onClick={onRetry}>{t("startup.retry")}</button>
      {onBackToShelf && <button onClick={onBackToShelf}>{t("titlebar.backToShelf")}</button>}
      <button onClick={onReset}>{t("startup.resetReader")}</button>
      <button onClick={() => void copy()}>{t("log.copyDiagnostics")}</button>
      {status === "copied" && <p role="status">{t("log.copyDiagnostics.copied")}</p>}
      {status === "manual" && <code>{report}</code>}
    </section>
  );
}

export class ErrorBoundary extends Component<RecoveryActions & { resetKey?: unknown; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  componentDidUpdate(prev: { resetKey?: unknown }) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  private recover(action?: () => void) {
    action?.();
    this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <RecoveryPage onRetry={() => this.recover(this.props.onRetry)} onBackToShelf={this.props.onBackToShelf}
      onReset={() => this.recover(this.props.onReset)} />;
  }
}
