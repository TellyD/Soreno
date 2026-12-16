import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AgentSessionMessage } from "../domain/agentSessions";
import type { SkillSummary } from "../domain/skills";
import type {
  DesignBoard,
  DesignConversationEntry,
  DesignFrame,
  DesignFrameGeometry,
  DesignLaunch,
} from "../domain/design";
import type {
  DesignHtmlChange,
  DesignPasteSource,
} from "../domain/designHistory";

export const loadDesignBoards = () => invoke<DesignBoard[]>("design_boards");
export const listDesignOmpSkills = (projectId: string | null) =>
  invoke<SkillSummary[]>("design_omp_skills", { projectId });
export const createDesignBoard = (
  name: string,
  autoNamed: boolean,
  projectId: string | null,
  executable: string,
  launch: DesignLaunch,
) =>
  invoke<DesignBoard>("design_create_board", {
    name,
    autoNamed,
    projectId,
    executable,
    ...launch,
  });
export const renameDesignBoard = (boardId: string, name: string) =>
  invoke<DesignBoard>("design_rename_board", { boardId, name });
/** Refused while the board's agent runs. */
export const setDesignBoardLaunch = (boardId: string, launch: DesignLaunch) =>
  invoke<DesignBoard>("design_set_board_launch", { boardId, ...launch });
export const deleteDesignBoard = (boardId: string) =>
  invoke<void>("design_delete_board", { boardId });
export const loadDesignConversation = (boardId: string) =>
  invoke<DesignConversationEntry[]>("design_conversation", { boardId });
export const loadDesignFrames = (boardId: string, preview = false) =>
  invoke<DesignFrame[]>("design_frames", { boardId, preview });
/** Only the fields a gesture changed: the database keeps the others, agent edits included. */
export type DesignFramePatch = Pick<DesignFrameGeometry, "boardId" | "id"> &
  Partial<Omit<DesignFrameGeometry, "boardId" | "id">>;
/** Returns each frame's full geometry from before the update, in order. */
export const updateDesignFrames = (frames: readonly DesignFramePatch[]) =>
  invoke<DesignFrameGeometry[]>("design_update_frames", { frames });
export const restoreDesignFrame = (frame: DesignFrame) =>
  invoke<DesignFrame>("design_restore_frame", { frame });
/** `paste`: copies the frame from its board, maybe another one, to this position instead of offsetting it. */
export const duplicateDesignFrame = (
  boardId: string,
  frameId: string,
  paste?: Pick<DesignFrame, "boardId" | "x" | "y">,
) =>
  invoke<DesignFrame>("design_duplicate_frame", {
    boardId,
    frameId,
    sourceBoardId: paste?.boardId,
    position: paste && [paste.x, paste.y],
  });
/** All or nothing, refused when a frame's HTML is no longer `before`. `source`: the board a pasted block comes from and the assets it brings. */
export const editDesignFrameHtml = (
  boardId: string,
  changes: readonly DesignHtmlChange[],
  source?: DesignPasteSource,
) => invoke<void>("design_edit_frame_html", { boardId, changes, source });
/** Returns the frame as it was deleted, for undo. */
export const deleteDesignFrame = (boardId: string, frameId: string) =>
  invoke<DesignFrame>("design_delete_frame", { boardId, frameId });
/** Fires with the board ID after the agent wrote one of its frames. */
export const listenDesignFramesChanged = (
  onChange: (boardId: string) => void,
) =>
  listen<{ boardId: string }>("design-frames-changed", (event) =>
    onChange(event.payload.boardId),
  );
export const linkDesignSession = (sessionId: string, boardId: string) =>
  invoke<void>("design_link_session", { sessionId, boardId });
export const unlinkDesignSession = (sessionId: string) =>
  invoke<void>("design_unlink_session", { sessionId });
export const sendDesignToSession = (sessionId: string, boardId: string) =>
  invoke<AgentSessionMessage>("design_send_to_session", { sessionId, boardId });
