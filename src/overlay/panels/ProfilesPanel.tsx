import {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Check, Image as ImageIcon, Move, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  clearProfileAvatar,
  createProfile,
  getActiveProfile,
  getProfileAvatar,
  hideOverlay,
  listProfiles,
  resizeOverlay,
  Profile,
  removeProfile,
  renameProfile,
  restoreProfileAvatar,
  setProfileAvatar,
  setProfileAvatarPosition,
  StoredImage,
  switchProfile,
} from "../../lib/tauriApi";
import { Focus, focusAfterDrag, focusAfterNudge, focusToCss, Size } from "../../lib/imageFocus";
import { IconButton } from "./IconButton";
import styles from "../../components/Toolbar/OverflowMenu.module.css";
import { t } from "../../i18n";

// Rows shown before the list scrolls. Keep in step with ProfileSwitcher.tsx.
const MAX_VISIBLE_PROFILES = 4;
const PROFILE_ROW_HEIGHT = 32;

const iconStyle: CSSProperties ={ padding: 2, opacity: 0.75, flexShrink: 0 };

/** Strips a `<button>` back to looking like the plain row text it replaced.
 * The row's main action has to be a real button (it used to be a `<div>`
 * wrapper with buttons illegally nested inside it — see the row markup). */
const rowButtonStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  textAlign: "left",
  background: "none",
  border: "none",
  padding: 0,
  font: "inherit",
  color: "inherit",
  cursor: "pointer",
};

function initialOf(name: string): string {
  return name.trim().slice(0, 2).toUpperCase() || "?";
}

// This panel renders inside the overlay webview — a small, precisely-sized
// native surface (see ProfileSwitcher.tsx's showOverlay call) rather than a
// full window, so native window.prompt()/confirm() dialogs render clipped
// with their buttons pushed off the visible surface. Renaming, creating, and
// removing all use inline in-panel state instead — no native dialogs.
export function ProfilesPanel() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  // Pictures, by profile id — fetched per profile because they are files on
  // disk rather than part of the profile record, and most profiles have none.
  const [avatars, setAvatars] = useState<Record<string, StoredImage | null>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createValue, setCreateValue] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  // --- Framing a picture inside the circle ------------------------------
  //
  // A photograph cropped to a circle keeps its middle, which on a photograph
  // of a person is rarely their face. This takes over the whole panel rather
  // than expanding a row: the panel is a 240×260 native surface whose size is
  // fixed by whoever opened it (see ProfileSwitcher.tsx), so there is no room
  // to add anything to a row — but plenty to show one thing at a time.
  const [framingId, setFramingId] = useState<string | null>(null);
  const [focus, setFocus] = useState<Focus>({ x: 50, y: 50 });
  // Remembered with the URL it belongs to: a size measured from the picture
  // before last would scale the drag by the wrong amount, which feels like
  // the pointer slipping.
  const [measured, setMeasured] = useState<Size & { url: string }>({
    url: "",
    width: 0,
    height: 0,
  });
  const dragRef = useRef<{ x: number; y: number; from: Focus } | null>(null);
  const frameRef = useRef<HTMLButtonElement>(null);
  // Whether this framing session began with a picture being chosen — what
  // makes Cancel mean "not this picture" rather than only "not this crop".
  const justPickedRef = useRef(false);
  const framing = profiles.find((p) => p.id === framingId) ?? null;
  const framingAvatar = framingId ? avatars[framingId] : null;

  // The picture's real size, which is what makes a drag move it by exactly
  // the distance the pointer travelled rather than some fraction of it.
  useEffect(() => {
    if (!framingAvatar) return;
    const image = new Image();
    image.onload = () =>
      setMeasured({
        url: framingAvatar.url,
        width: image.naturalWidth,
        height: image.naturalHeight,
      });
    image.src = framingAvatar.url;
  }, [framingAvatar]);

  // Zero until this picture has been measured, which `focusAfterDrag` reads
  // as "nothing to move yet" rather than dividing by it.
  const natural: Size =
    framingAvatar && measured.url === framingAvatar.url ? measured : { width: 0, height: 0 };

  // The circle takes focus as it appears, so the arrow keys and Enter/Escape
  // work without first having to guess that the picture is what to click on.
  useEffect(() => {
    if (framingId) frameRef.current?.focus();
  }, [framingId]);

  function startFraming(id: string, picture: StoredImage | null) {
    if (!picture) return;
    // Framing an existing picture: Cancel here has only the crop to undo.
    // `choosePicture` sets this back after calling us.
    justPickedRef.current = false;
    setEditingId(null);
    setConfirmRemoveId(null);
    setCreating(false);
    setFocus({ x: picture.x, y: picture.y });
    setFramingId(id);
  }

  /** Picks a picture, then goes straight to framing it — the moment someone
   * has just seen it land in the circle is when they know whether it is
   * showing the right part of itself. */
  function choosePicture(id: string) {
    void setProfileAvatar(id).then((chosen) => {
      if (!chosen) return;
      void getProfileAvatar(id).then((picture) => {
        // No picture to frame after one was just stored means it could not
        // be read back. Framing never opens, so its Cancel — the only way
        // out of a picture just chosen — never appears either: undo it here
        // instead of leaving the profile wearing something unreadable that
        // only "Remove" could clear.
        if (!picture) {
          void restoreProfileAvatar(id).then(() =>
            getProfileAvatar(id).then((restored) =>
              setAvatars((prev) => ({ ...prev, [id]: restored })),
            ),
          );
          return;
        }
        setAvatars((prev) => ({ ...prev, [id]: picture }));
        startFraming(id, picture);
        justPickedRef.current = true;
      });
    });
  }

  /** Cancelling a picture that was just chosen puts back the one it replaced
   * — the picker opens straight into framing, so this is the only chance to
   * decide against the photograph itself, and keeping it while discarding
   * the drag was the opposite of what the button says. */
  function commitFraming(save: boolean) {
    const id = framingId;
    setFramingId(null);
    dragRef.current = null;
    const picked = justPickedRef.current;
    justPickedRef.current = false;
    if (!id) return;
    if (!save) {
      if (picked)
        void restoreProfileAvatar(id).then(() =>
          getProfileAvatar(id).then((picture) =>
            setAvatars((prev) => ({ ...prev, [id]: picture })),
          ),
        );
      return;
    }
    void setProfileAvatarPosition(id, focus.x, focus.y)
      .then(() =>
        setAvatars((prev) => {
          const picture = prev[id];
          return picture ? { ...prev, [id]: { ...picture, ...focus } } : prev;
        }),
      )
      // Rejects when the picture went away while the circle was open (it can
      // be removed from the row behind this view) — see the same catch in
      // NewTabPage's `stopAdjusting`.
      .catch(() =>
        getProfileAvatar(id).then((picture) => setAvatars((prev) => ({ ...prev, [id]: picture }))),
      );
  }

  function onFramePointerDown(e: ReactPointerEvent<HTMLButtonElement>) {
    dragRef.current = { x: e.clientX, y: e.clientY, from: focus };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onFramePointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const box = frameRef.current?.getBoundingClientRect();
    if (!box) return;
    setFocus(
      focusAfterDrag(
        drag.from,
        e.clientX - drag.x,
        e.clientY - drag.y,
        { width: box.width, height: box.height },
        natural,
      ),
    );
  }

  function onFrameKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
    if (e.key === "Escape") return commitFraming(false);
    if (e.key === "Enter") return commitFraming(true);
    // Held Shift for a sweep, plain for a nudge — the circle is small, and
    // two percent of a large photograph is a hair's width in it.
    const step = e.shiftKey ? 10 : 2;
    const by: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = by[e.key];
    if (!delta) return;
    e.preventDefault();
    setFocus((current) => focusAfterNudge(current, delta[0], delta[1]));
  }

  function refresh() {
    void Promise.all([listProfiles(), getActiveProfile()]).then(([list, active]) => {
      setProfiles(list);
      setActiveId(active);
      // Pictures come one call per profile; the list renders immediately and
      // each avatar replaces its initial as it arrives.
      void Promise.all(
        list.map((profile) =>
          getProfileAvatar(profile.id).then((url) => [profile.id, url] as const),
        ),
      ).then((pairs) => setAvatars(Object.fromEntries(pairs)));
    });
  }

  useEffect(refresh, []);

  function handleSwitch(id: string) {
    if (id === activeId) return;
    void hideOverlay();
    void switchProfile(id); // restarts the app — nothing more happens here
  }

  function startRename(profile: Profile, e: ReactMouseEvent) {
    e.stopPropagation();
    setConfirmRemoveId(null);
    setCreating(false);
    setEditingId(profile.id);
    setEditValue(profile.name);
  }

  function commitRename(profile: Profile) {
    const name = editValue.trim();
    setEditingId(null);
    if (name && name !== profile.name) {
      void renameProfile(profile.id, name).then(refresh);
    }
  }

  function handleRenameKeyDown(e: ReactKeyboardEvent<HTMLInputElement>, profile: Profile) {
    if (e.key === "Enter") commitRename(profile);
    else if (e.key === "Escape") setEditingId(null);
  }

  function startRemove(profile: Profile, e: ReactMouseEvent) {
    e.stopPropagation();
    setEditingId(null);
    setCreating(false);
    setConfirmRemoveId(profile.id);
  }

  function commitRemove(profile: Profile, e: ReactMouseEvent) {
    e.stopPropagation();
    setConfirmRemoveId(null);
    void removeProfile(profile.id).then(refresh);
  }

  function startCreate() {
    setEditingId(null);
    setConfirmRemoveId(null);
    setCreateValue("");
    setCreating(true);
  }

  function commitCreate() {
    const name = createValue.trim();
    setCreating(false);
    if (!name) return;
    void createProfile(name).then(refresh);
  }

  function handleCreateKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") commitCreate();
    else if (e.key === "Escape") setCreating(false);
  }

  // The overlay is a native window sized before this renders: it follows the
  // content, so one profile gives a short panel and a fifth starts a scroll.
  const isFraming = !!(framing && framingAvatar);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const fit = () => void resizeOverlay(window.innerWidth, Math.ceil(el.scrollHeight));
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isFraming]);

  // The framing view replaces the list rather than sitting inside it: one
  // thing at a time is the only way a 240-pixel panel can show a picture big
  // enough to aim at.
  if (framing && framingAvatar) {
    return (
      <div
        ref={rootRef}
        className={styles.menu}
        style={{
          position: "static",
          inset: "auto",
          width: "100%",
          height: "auto",
          minHeight: 260,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 10,
          padding: 12,
        }}
      >
        <span style={{ fontSize: 12, color: "var(--text-secondary)", alignSelf: "flex-start" }}>
          {t("Picture for")}{" "}{framing.name}
        </span>

        {/* Shown as the circle it will actually be, at the largest size the
            panel allows: framing a photograph inside a square preview and
            hoping is how you end up with an off-centre face. */}
        <button
          type="button"
          ref={frameRef}
          aria-label={t("Drag to choose which part of the picture shows for {0}. Arrow keys move it, Enter keeps it, Escape puts it back.", { 0: framing.name })}
          onPointerDown={onFramePointerDown}
          onPointerMove={onFramePointerMove}
          onPointerUp={() => (dragRef.current = null)}
          onPointerCancel={() => (dragRef.current = null)}
          onKeyDown={onFrameKeyDown}
          style={{
            width: 128,
            height: 128,
            flexShrink: 0,
            borderRadius: "50%",
            overflow: "hidden",
            padding: 0,
            border: "none",
            background: "none",
            cursor: "grab",
            touchAction: "none",
            outline: "none",
            boxShadow: "0 0 0 1px var(--border-soft)",
          }}
        >
          <img
            src={framingAvatar.url}
            alt=""
            draggable={false}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition: focusToCss(focus),
              display: "block",
              pointerEvents: "none",
            }}
          />
        </button>

        <span
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            fontSize: 11,
            color: "var(--text-tertiary)",
            textAlign: "center",
          }}
        >
          <Move size={12} strokeWidth={2.25} />
          {t("Drag it, or use the arrow keys")}
        </span>

        <div style={{ display: "flex", gap: 6, marginTop: "auto" }}>
          <IconButton title={t("Keep this position")} onClick={() => commitFraming(true)} style={iconStyle}>
            <Check size={14} strokeWidth={2.5} />
          </IconButton>
          <IconButton title={t("Choose a different picture")} onClick={() => choosePicture(framing.id)} style={iconStyle}>
            <ImageIcon size={13} strokeWidth={2.25} />
          </IconButton>
          <IconButton
            title={t("Remove the picture")}
            onClick={() => {
              const id = framing.id;
              setFramingId(null);
              void clearProfileAvatar(id).then(() =>
                setAvatars((prev) => ({ ...prev, [id]: null })),
              );
            }}
            style={iconStyle}
          >
            <Trash2 size={13} strokeWidth={2.25} />
          </IconButton>
          <IconButton title={t("Cancel")} onClick={() => commitFraming(false)} style={iconStyle}>
            <X size={14} strokeWidth={2.25} />
          </IconButton>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={styles.menu}
      role="menu"
      style={{ position: "static", inset: "auto", width: "100%", height: "auto" }}
    >
      <div style={{ maxHeight: MAX_VISIBLE_PROFILES * PROFILE_ROW_HEIGHT, overflowY: "auto" }}>
      {profiles.map((profile) => {
        if (editingId === profile.id) {
          return (
            <div key={profile.id} className={styles.item} style={{ gap: 6 }}>
              <input
                autoFocus
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                onKeyDown={(e) => handleRenameKeyDown(e, profile)}
                onClick={(e) => e.stopPropagation()}
                style={inputStyle}
              />
              <IconButton title={t("Save")} onClick={() => commitRename(profile)} style={iconStyle}>
                <Check size={14} strokeWidth={2.5} />
              </IconButton>
              <IconButton title={t("Cancel")} onClick={() => setEditingId(null)} style={iconStyle}>
                <X size={14} strokeWidth={2.25} />
              </IconButton>
            </div>
          );
        }

        if (confirmRemoveId === profile.id) {
          return (
            <div key={profile.id} className={styles.item} style={{ justifyContent: "space-between" }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12 }}>
                {t("Remove \"{name}\"?", { name: profile.name })}
              </span>
              <span style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <IconButton
                  title={t("Delete the profile with its history, bookmarks and cookies")}
                  onClick={(e) => commitRemove(profile, e)}
                  style={{ padding: 2, opacity: 0.9, color: "var(--danger, #e5484d)" }}
                >
                  <Check size={14} strokeWidth={2.5} />
                </IconButton>
                <IconButton title={t("Cancel")} onClick={() => setConfirmRemoveId(null)} style={iconStyle}>
                  <X size={14} strokeWidth={2.25} />
                </IconButton>
              </span>
            </div>
          );
        }

        // A row, not a button containing buttons: the rename/remove actions
        // are real `<button>`s now, and nesting those inside an outer
        // `<button>` was invalid HTML as well as unreachable by keyboard.
        return (
          <div
            key={profile.id}
            className={styles.item}
            style={{ justifyContent: "space-between", cursor: "default" }}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => handleSwitch(profile.id)}
              style={{ ...rowButtonStyle, display: "flex", alignItems: "center", gap: 8 }}
            >
              <span
                style={{
                  width: 18,
                  height: 18,
                  flexShrink: 0,
                  borderRadius: "50%",
                  overflow: "hidden",
                  // Same as the toolbar button: the colour is the avatar
                  // when there is no picture, and nothing at all when there
                  // is — otherwise it frames the photo in a ring.
                  background: avatars[profile.id] ? "transparent" : profile.color,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 9,
                  fontWeight: 700,
                  color: "var(--on-accent)",
                }}
              >
                {avatars[profile.id] ? (
                  <img
                    src={avatars[profile.id]!.url}
                    alt=""
                    style={{
                      width: "100%",
                      height: "100%",
                      borderRadius: "50%",
                      objectFit: "cover",
                      objectPosition: focusToCss(avatars[profile.id]!),
                    }}
                  />
                ) : (
                  initialOf(profile.name)
                )}
              </span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {profile.name}
              </span>
              {/* "This is the one you're in" — a state, so it belongs beside
                  the name rather than in the row of things you can press. It
                  used to sit at the head of that row, which pushed every
                  action one place sideways on the active profile and made
                  the list look like it had different buttons per row. */}
              {profile.id === activeId && (
                <Check size={13} strokeWidth={2.5} style={{ flexShrink: 0, opacity: 0.8 }} />
              )}
            </button>
            <span style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
              {/* One button, two jobs: with no picture it opens the picker,
                  and with one it opens the editor — where changing, framing
                  and removing the picture all are. It used to *delete* the
                  picture on the second press, which is a lot to hang on an
                  icon that looks the same either way, and left nowhere to
                  put the framing controls. */}
              <IconButton
                title={avatars[profile.id] ? t("Position or change the picture") : t("Choose a picture")}
                onClick={(e) => {
                  e.stopPropagation();
                  const picture = avatars[profile.id];
                  if (picture) startFraming(profile.id, picture);
                  else choosePicture(profile.id);
                }}
                style={iconStyle}
              >
                <ImageIcon size={12} strokeWidth={2.25} />
              </IconButton>
              <IconButton title={t("Rename profile")} onClick={(e) => startRename(profile, e)} style={iconStyle}>
                <Pencil size={12} strokeWidth={2.25} />
              </IconButton>
              {/* Always present, refusing on the profile you are using —
                  the column stays straight and the reason is in the
                  tooltip, which a button that simply wasn't there could
                  never explain. */}
              <IconButton
                title={
                  profile.id === activeId
                    ? t("You can’t remove the profile you’re using")
                    : t("Remove profile")
                }
                disabled={profile.id === activeId}
                onClick={(e) => startRemove(profile, e)}
                style={iconStyle}
              >
                <Trash2 size={12} strokeWidth={2.25} />
              </IconButton>
            </span>
          </div>
        );
      })}
      </div>

      {creating ? (
        <div className={styles.item} style={{ gap: 6 }}>
          <input
            autoFocus
            placeholder={t("Profile name")}
            value={createValue}
            onChange={(e) => setCreateValue(e.target.value)}
            onKeyDown={handleCreateKeyDown}
            onClick={(e) => e.stopPropagation()}
            style={inputStyle}
          />
          <IconButton title={t("Create")} onClick={commitCreate} style={iconStyle}>
            <Check size={14} strokeWidth={2.5} />
          </IconButton>
          <IconButton title={t("Cancel")} onClick={() => setCreating(false)} style={iconStyle}>
            <X size={14} strokeWidth={2.25} />
          </IconButton>
        </div>
      ) : (
        <button className={styles.item} role="menuitem" onClick={startCreate}>
          <Plus size={14} strokeWidth={2.25} />
          {t("Add profile")}
        </button>
      )}
    </div>
  );
}

const inputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  background: "var(--bg-inset, rgba(255,255,255,0.06))",
  color: "inherit",
  border: "1px solid var(--border-soft)",
  borderRadius: 4,
  padding: "3px 6px",
  fontSize: 12,
  outline: "none",
};
