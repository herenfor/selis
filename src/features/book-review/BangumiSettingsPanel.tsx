import { useCallback, useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  clearBangumiToken,
  getBangumiConfig,
  isBangumiSupported,
  saveBangumiToken,
  verifyBangumiToken,
  type BangumiConfigDto,
} from "../../platform/bangumi";
import { useUiText } from "../../ui/localization/UiLanguageProvider";
import { bangumiErrorText } from "./bangumiErrors";
import "./bookReview.css";

const BANGUMI_TOKEN_HELP_URL = "https://next.bgm.tv/demo/access-token";

export interface BangumiSettingsPanelProps {
  /** Guard against ShelfWarmupPortals: only load config when panel is genuinely active. */
  active: boolean;
}

export function BangumiSettingsPanel({ active }: BangumiSettingsPanelProps) {
  const { t } = useUiText();
  const supported = isBangumiSupported();
  const [config, setConfig] = useState<BangumiConfigDto>({
    connected: false,
    tokenHint: null,
    username: null,
    nickname: null,
    avatarUrl: null,
  });
  const [tokenInput, setTokenInput] = useState("");
  const [busy, setBusy] = useState<"connect" | "verify" | "clear" | null>(null);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!active || !supported) return;
    let live = true;
    void getBangumiConfig()
      .then((loaded) => {
        if (live) setConfig(loaded);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [active, supported]);

  const handleConnect = useCallback(async () => {
    const trimmed = tokenInput.trim();
    if (!trimmed || busy) return;
    setBusy("connect");
    setStatus(null);
    try {
      const saved = await saveBangumiToken(trimmed);
      setConfig(saved);
      setTokenInput("");
      setStatus({
        kind: "ok",
        text: t("bookReview.bangumi.settings.connectedOk", {
          nickname: saved.nickname ?? saved.username ?? "Bangumi",
        }),
      });
    } catch (error) {
      setStatus({ kind: "error", text: bangumiErrorText(t, error) });
    } finally {
      setBusy(null);
    }
  }, [busy, t, tokenInput]);

  const handleVerify = useCallback(async () => {
    if (busy) return;
    setBusy("verify");
    setStatus(null);
    try {
      const verified = await verifyBangumiToken();
      setConfig(verified);
      setStatus({
        kind: "ok",
        text: t("bookReview.bangumi.settings.verifiedOk", {
          nickname: verified.nickname ?? verified.username ?? "Bangumi",
        }),
      });
    } catch (error) {
      setStatus({ kind: "error", text: bangumiErrorText(t, error) });
    } finally {
      setBusy(null);
    }
  }, [busy, t]);

  const handleDisconnect = useCallback(async () => {
    if (busy) return;
    setBusy("clear");
    setStatus(null);
    try {
      const cleared = await clearBangumiToken();
      setConfig(cleared);
      setTokenInput("");
      setStatus({ kind: "ok", text: t("bookReview.bangumi.settings.disconnected") });
    } catch (error) {
      setStatus({ kind: "error", text: bangumiErrorText(t, error) });
    } finally {
      setBusy(null);
    }
  }, [busy, t]);

  const handleOpenTokenPage = useCallback(() => {
    if (supported) {
      void openUrl(BANGUMI_TOKEN_HELP_URL).catch(() => {
        window.open(BANGUMI_TOKEN_HELP_URL, "_blank", "noopener,noreferrer");
      });
    } else {
      window.open(BANGUMI_TOKEN_HELP_URL, "_blank", "noopener,noreferrer");
    }
  }, [supported]);

  if (!supported) {
    return (
      <div className="shelf-settings-card book-review-bgm-settings">
        <p className="book-review-bgm-intro">{t("bookReview.bangumi.settings.unsupported")}</p>
      </div>
    );
  }

  return (
    <div className="book-review-bgm-settings">
      <div className="shelf-settings-card book-review-bgm-card">
        <p className="book-review-bgm-intro">{t("bookReview.bangumi.settings.intro")}</p>

        <div className={`book-review-bgm-account${config.connected ? " is-connected" : ""}`}>
          <div className="book-review-bgm-account-meta">
            <strong>
              {config.connected
                ? t("bookReview.bangumi.settings.connectedAs", {
                    nickname: config.nickname ?? config.username ?? "",
                    username: config.username ?? "",
                  })
                : t("bookReview.bangumi.settings.notConnected")}
            </strong>
            {config.connected && config.tokenHint && (
              <span>{t("bookReview.bangumi.settings.tokenSaved", { hint: config.tokenHint })}</span>
            )}
          </div>
          <button
            type="button"
            className="ui-btn"
            onClick={handleOpenTokenPage}
          >
            {t("bookReview.bangumi.settings.getToken")}
          </button>
        </div>

        <label className="book-review-field">
          <span>{t("bookReview.bangumi.settings.token")}</span>
          <input
            type="password"
            value={tokenInput}
            placeholder={t("bookReview.bangumi.settings.tokenPlaceholder")}
            disabled={busy !== null}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTokenInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void handleConnect();
              }
            }}
          />
        </label>

        <div className="book-review-bgm-actions">
          <button
            type="button"
            className="ui-btn is-primary"
            disabled={busy !== null || !tokenInput.trim()}
            onClick={() => void handleConnect()}
          >
            {busy === "connect"
              ? t("bookReview.bangumi.settings.connecting")
              : t("bookReview.bangumi.settings.connect")}
          </button>
          {config.connected && (
            <>
              <button
                type="button"
                className="ui-btn"
                disabled={busy !== null}
                onClick={() => void handleVerify()}
              >
                {busy === "verify"
                  ? t("bookReview.bangumi.settings.connecting")
                  : t("bookReview.bangumi.settings.verify")}
              </button>
              <button
                type="button"
                className="ui-btn is-danger"
                disabled={busy !== null}
                onClick={() => void handleDisconnect()}
              >
                {t("bookReview.bangumi.settings.disconnect")}
              </button>
            </>
          )}
        </div>

        {status && (
          <p
            className={`book-review-status is-${status.kind}`}
            role={status.kind === "error" ? "alert" : "status"}
          >
            {status.text}
          </p>
        )}
      </div>
    </div>
  );
}
