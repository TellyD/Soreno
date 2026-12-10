import { Menu } from "@base-ui/react/menu";
import {
  Ellipsis,
  ExternalLink,
  FolderPlus,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
} from "lucide-react";
import type { RefObject } from "react";
import type { ForgeRequestDetail, ForgeUpdateAction } from "../../domain/forge";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { MenuItem, MenuSurface } from "../ui/Menu";
import { useGitStrings } from "./gitStrings";

export function GitForgeRequestActions({
  detail,
  actionsRef,
  acting,
  detailFresh,
  mergeBlockedReason,
  canCheckout,
  worktreeBlocked,
  switchBlocker,
  onMerge,
  onUpdate,
  onCheckout,
  onOpenUrl,
}: {
  detail: ForgeRequestDetail;
  actionsRef: RefObject<HTMLDivElement | null>;
  acting: boolean;
  detailFresh: boolean;
  mergeBlockedReason: string | undefined;
  canCheckout: boolean;
  worktreeBlocked: boolean;
  switchBlocker: string | null;
  onMerge: () => void;
  onUpdate: (request: ForgeRequestDetail, action: ForgeUpdateAction) => void;
  onCheckout: (
    request: ForgeRequestDetail,
    target: "worktree" | "switch",
  ) => Promise<void>;
  onOpenUrl: (url: string) => void;
}) {
  const s = useGitStrings();
  return (
    <div className="git-forge-actions" ref={actionsRef}>
      {detail.state === "open" ? (
        <Button
          size="small"
          variant="primary"
          startIcon={<GitMerge />}
          title={mergeBlockedReason}
          aria-description={mergeBlockedReason}
          disabled={
            acting ||
            !detailFresh ||
            detail.mergeBlockers.length > 0 ||
            !detail.mergeMethods.length
          }
          onClick={onMerge}
        >
          {s.forgeMerge}
        </Button>
      ) : null}
      {detail.draft && detail.state === "open" ? (
        <Button
          size="small"
          disabled={acting}
          onClick={() => onUpdate(detail, "ready")}
        >
          {s.forgeReady}
        </Button>
      ) : null}
      <span className="git-forge-actions-end">
        <IconButton
          size="small"
          aria-label={s.forgeOpenBrowser}
          title={s.forgeOpenBrowser}
          onClick={() => onOpenUrl(detail.url)}
        >
          <ExternalLink />
        </IconButton>
        {detail.state !== "merged" ? (
          <Menu.Root modal={false}>
            <Menu.Trigger
              render={
                <IconButton
                  size="small"
                  aria-label={s.moreActions}
                  title={s.moreActions}
                >
                  <Ellipsis />
                </IconButton>
              }
            />
            <Menu.Portal>
              <Menu.Positioner
                className="agent-menu-positioner"
                sideOffset={4}
                align="end"
                collisionPadding={8}
              >
                <Menu.Popup render={<MenuSurface className="git-forge-menu" />}>
                  {detail.state === "open" && canCheckout ? (
                    <>
                      <Menu.Item
                        nativeButton
                        disabled={worktreeBlocked}
                        render={<MenuItem leading={<FolderPlus />} />}
                        onClick={() => void onCheckout(detail, "worktree")}
                      >
                        {s.forgeCheckoutWorktree}
                      </Menu.Item>
                      <Menu.Item
                        nativeButton
                        disabled={worktreeBlocked || !!switchBlocker}
                        render={
                          <MenuItem
                            leading={<GitBranch />}
                            aria-description={switchBlocker ?? undefined}
                            title={switchBlocker ?? undefined}
                          />
                        }
                        onClick={() => void onCheckout(detail, "switch")}
                      >
                        {s.forgeCheckoutHere}
                      </Menu.Item>
                      <Menu.Separator className="agent-menu-separator" />
                    </>
                  ) : null}
                  <Menu.Item
                    nativeButton
                    disabled={acting}
                    render={
                      <MenuItem
                        leading={
                          detail.state === "open" ? (
                            <GitPullRequestClosed />
                          ) : (
                            <GitPullRequest />
                          )
                        }
                      />
                    }
                    onClick={() =>
                      onUpdate(
                        detail,
                        detail.state === "open" ? "close" : "reopen",
                      )
                    }
                  >
                    {detail.state === "open" ? s.forgeClose : s.forgeReopen}
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        ) : null}
      </span>
    </div>
  );
}
