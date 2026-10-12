import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import { t } from "../../i18n";

export interface QrCodePayload {
  url: string;
}

// Generated entirely offline (the `qrcode` package encodes locally, no
// network request) — this browser doesn't send URLs to a remote QR service
// the way some "share to phone" features do.
export function QrCodePanel({ payload }: { payload: QrCodePayload }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  // The old code is wrong the instant the address changes, so it goes before
  // the render rather than after it — a QR code for the previous page is worse
  // than none at all, since it scans.
  useResetOnChange(payload.url, () => setDataUrl(null));

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(payload.url, { width: 176, margin: 1 })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [payload.url]);

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        padding: 12,
        background: "var(--bg-panel)",
        border: "1px solid var(--border-soft)",
        borderRadius: 10,
      }}
    >
      {dataUrl ? (
        <img src={dataUrl} width={176} height={176} alt={t("QR code for {0}", { 0: payload.url })} style={{ borderRadius: 6 }} />
      ) : (
        <div style={{ width: 176, height: 176 }} />
      )}
      <div
        style={{
          fontSize: 11,
          color: "var(--text-tertiary)",
          maxWidth: 176,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
        title={payload.url}
      >
        {payload.url}
      </div>
    </div>
  );
}
