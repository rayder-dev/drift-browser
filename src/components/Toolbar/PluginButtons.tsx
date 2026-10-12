import { CSSProperties, useEffect, useState } from "react";
import { Puzzle } from "lucide-react";
import { PluginButtonView, pluginFileUrl, PluginUi, runPluginCommand } from "../../lib/tauriApi";
import { localizedTitle } from "../../lib/usePluginUi";
import styles from "./Toolbar.module.css";

/**
 * A plugin's icon, painted in the button's own colour. The file is only the
 * shape (a CSS mask over `currentColor`), so it follows the theme, hover and
 * accent like the browser's other icons whatever colour the file is drawn in.
 */
export function PluginButtonIcon({
  pluginId,
  icon,
  size = 15,
}: {
  pluginId: string;
  icon: string | null;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const url = icon ? pluginFileUrl(pluginId, icon) : null;

  // A mask has no onError: load the file once as an image so a missing icon
  // falls back to the puzzle piece instead of an empty button.
  useEffect(() => {
    if (!url) return;
    setFailed(false);
    const probe = new Image();
    probe.onerror = () => setFailed(true);
    probe.src = url;
    return () => {
      probe.onerror = null;
    };
  }, [url]);

  if (!url || failed) return <Puzzle size={size} strokeWidth={2.25} />;
  return (
    <span
      className={styles.pluginIcon}
      aria-hidden="true"
      style={{ ["--plugin-icon" as string]: `url("${url}")`, width: size, height: size } as CSSProperties}
    />
  );
}

export function PluginButton({
  pluginId,
  button,
  className = styles.navButton,
  active = false,
  onClick,
  showLabel = false,
}: {
  pluginId: string;
  button: PluginButtonView;
  className?: string;
  /** Drawn as the one that is open, like the current tab. */
  active?: boolean;
  /** Replaces running the button's command. */
  onClick?: () => void;
  showLabel?: boolean;
}) {
  if (button.hidden) return null;
  const title = localizedTitle(button.title, button.titles);

  return (
    <button
      className={className}
      title={title}
      aria-label={title}
      disabled={button.disabled}
      data-active={active || undefined}
      aria-pressed={onClick ? active : undefined}
      onClick={onClick ?? (() => void runPluginCommand(pluginId, button.command).catch(() => {}))}
    >
      <PluginButtonIcon pluginId={pluginId} icon={button.icon} />
      {showLabel && <span>{title}</span>}
    </button>
  );
}

/** Every button a plugin offers, the main one first. */
export function buttonsOf(plugin: PluginUi): PluginButtonView[] {
  return [...(plugin.button ? [plugin.button] : []), ...plugin.extraButtons];
}

