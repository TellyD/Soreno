import { useLayoutEffect, useState } from "react";
import type { DesignFrame } from "../../domain/design";
import type { DesignFrameMode } from "../../domain/designFrameDocument";
import { DesignFrameView } from "./DesignFrameView";

/** A frame in a reveal batch: its batch while its new document waits, and its reveal once painted. */
type RevealMember = { batch?: RevealBatch; reveal?: () => void };

/** New documents that show together once all are painted: both ends of a block moved between frames. */
export class RevealBatch {
  // A batch merged into another one forwards its later members to it.
  private into?: RevealBatch;
  // Each member points back here while it waits.
  private readonly waiting = new Set<RevealMember>();

  private root() {
    let batch: RevealBatch = this;
    while (batch.into) batch = batch.into;
    // Later lookups skip the intermediate batches.
    if (batch !== this) this.into = batch;
    return batch;
  }

  /** Waits for a member's new document. A member still waiting elsewhere brings that batch along: a replacement or mode switch never splits a pair. */
  join(member: RevealMember) {
    let batch = this.root();
    const previous = member.batch;
    if (previous && previous !== batch) {
      if (batch.waiting.size) {
        for (const other of previous.waiting) {
          other.batch = batch;
          batch.waiting.add(other);
        }
        previous.waiting.clear();
        previous.into = batch;
      } else {
        // An empty batch has nothing to bring: the previous one goes on.
        batch.into = previous;
        batch = previous;
      }
    }
    member.batch = batch;
    member.reveal = undefined;
    batch.waiting.add(member);
  }

  /** A removed member no longer holds the others. */
  static leave(member: RevealMember) {
    const batch = member.batch;
    if (!batch) return;
    batch.waiting.delete(member);
    member.batch = member.reveal = undefined;
    batch.flush();
  }

  static ready(member: RevealMember, reveal: () => void) {
    if (!member.batch) return;
    member.reveal = reveal;
    member.batch.flush();
  }

  private flush() {
    for (const member of this.waiting) if (!member.reveal) return;
    const members = [...this.waiting];
    this.waiting.clear();
    for (const member of members) {
      const reveal = member.reveal!;
      member.batch = member.reveal = undefined;
      reveal();
    }
  }
}

export function DesignCanvasFrame({
  frame,
  mode,
  editable,
  spaceHeld,
  iframes,
  batch,
}: {
  frame: DesignFrame;
  mode: DesignFrameMode;
  editable: boolean;
  spaceHeld: boolean;
  iframes: Map<string, HTMLIFrameElement>;
  /** Shared by the frames whose HTML changes in the same render. */
  batch: RevealBatch;
}) {
  const blocks = mode === "blocks";
  // A new block session needs its own private port, even on a quick switch back.
  const [current, setCurrent] = useState<{
    blocks: boolean;
    frame: DesignFrame;
    key: number;
    batch?: RevealBatch;
  }>({ blocks, frame, key: 0 });
  const [painted, setPainted] = useState(current);
  const [member] = useState<RevealMember>({});
  if (blocks !== current.blocks || frame.html !== current.frame.html)
    setCurrent({
      blocks,
      frame,
      key: current.key + 1,
      // A mode switch alone shows each frame as soon as it is ready, unless it is still waiting for a pair.
      batch: frame.html !== current.frame.html ? batch : new RevealBatch(),
    });
  useLayoutEffect(() => current.batch?.join(member), [current, member]);
  useLayoutEffect(() => () => RevealBatch.leave(member), [member]);
  const switching = painted !== current;
  const interactive = mode !== "canvas" && !switching;

  return (
    <>
      {switching && (
        <DesignFrameView
          key={painted.key}
          frame={painted.frame}
          interactive={editable && !painted.blocks}
          editingBlocks={painted.blocks}
          aria-hidden="true"
          inert
          tabIndex={-1}
        />
      )}
      <DesignFrameView
        key={current.key}
        frame={frame}
        interactive={editable && !blocks}
        editingBlocks={blocks}
        ref={(element) => {
          if (element) iframes.set(frame.id, element);
          else iframes.delete(frame.id);
        }}
        onLoad={({ currentTarget: element }) => {
          element.dataset.loaded = "";
          element.contentWindow?.postMessage(
            { type: "soreno-frame-mode", mode },
            "*",
          );
          if (!switching) return;
          // The load event precedes the WebView's first paint.
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (iframes.get(frame.id) === element)
                RevealBatch.ready(member, () => setPainted(current));
            }),
          );
        }}
        tabIndex={interactive ? undefined : -1}
        style={{
          opacity: switching ? 0 : undefined,
          pointerEvents: interactive && !spaceHeld ? undefined : "none",
        }}
      />
    </>
  );
}
