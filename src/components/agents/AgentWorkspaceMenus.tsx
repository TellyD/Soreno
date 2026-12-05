import { ContextMenu } from "@base-ui/react/context-menu";
import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import {
  Check,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  Folders,
  FolderPlus,
  GitBranch,
  Pencil,
  Plus,
  Server,
  Shapes,
  SlidersHorizontal,
  SquareTerminal,
  Star,
  X,
} from "lucide-react";
import {
  Fragment,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  agentPresets,
  visibleAgentPresets,
  type AgentProject,
  type AgentSession,
} from "../../domain/agentSessions";
import { useAppSettings } from "../../settings";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { IconButton } from "../ui/IconButton";
import { MenuItem, MenuSurface } from "../ui/Menu";
import type { AgentProjectGroup } from "./AgentForms";
import { useAgentStrings } from "./agentStrings";
import type { ProjectRailSection } from "./AgentProjectList";
import { AgentProviderIcon } from "./AgentProviderIcon";
import {
  isContextMenuKey,
  openContextMenuFromKeyboard,
} from "./contextMenuKeyboard";

// Rows can number in the hundreds: menu items are only built while the popup is mounted.
function RowContextMenuActions({ render }: { render: () => ReactNode }) {
  return render();
}

export function RowContextMenu({
  children,
  actions,
  disabled,
  returnFocusRef,
  className,
}: {
  children: ReactNode;
  actions: () => ReactNode;
  disabled: boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const target = () =>
    row.current?.querySelector<HTMLElement>(
      ".nav-item, .agent-session-tab, .agent-activity-session, .agent-priority-session, .agent-project-group-toggle",
    ) ?? null;
  return (
    <ContextMenu.Root
      disabled={disabled}
      onOpenChange={(open) => {
        if (open) returnFocusRef.current = target();
      }}
    >
      <ContextMenu.Trigger
        ref={row}
        className={className}
        onKeyDown={(event) => {
          if (isContextMenuKey(event))
            openContextMenuFromKeyboard(event, row.current!);
        }}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner
          className="agent-menu-positioner"
          collisionPadding={8}
        >
          <ContextMenu.Popup
            render={<MenuSurface className="agent-actions-menu" />}
            finalFocus={() =>
              document.querySelector(
                '[aria-modal="true"], [data-agent-project-appearance]',
              )
                ? false
                : target()
            }
          >
            <RowContextMenuActions render={actions} />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

// `grouping` limits an option to the rail view where it has an effect;
// `requires` names the detail it is drawn inside.
const railDetails = [
  { id: "host", icon: <Server />, label: "railHost" },
  { id: "branch", icon: <GitBranch />, label: "railBranch" },
  { id: "project", icon: <Folder />, label: "railProject", grouping: "status" },
  {
    id: "projectIcon",
    icon: <Shapes />,
    label: "railProjectIcon",
    grouping: "status",
    requires: "project",
  },
  { id: "groupSummary", icon: <Folders />, label: "railGroupSummary" },
  { id: "terminals", icon: <SquareTerminal />, label: "railTerminals" },
] as const;

export function ProjectViewControls({
  filterDisabled,
  collapseDisabled,
  allCollapsed,
  statusGrouping,
  onlyWithAgents,
  onOnlyWithAgentsChange,
  hiddenDetails,
  onHiddenDetailsChange,
  onToggleCollapseAll,
}: {
  filterDisabled: boolean;
  collapseDisabled: boolean;
  allCollapsed: boolean;
  statusGrouping: boolean;
  onlyWithAgents: boolean;
  onOnlyWithAgentsChange: (value: boolean) => void;
  hiddenDetails: ReadonlySet<string>;
  onHiddenDetailsChange: (value: Set<string>) => void;
  onToggleCollapseAll: () => void;
}) {
  const s = useAgentStrings();
  const collapseLabel = allCollapsed
    ? s.expandAllProjects
    : s.collapseAllProjects;
  const grouping = statusGrouping ? "status" : "project";
  return (
    <>
      <Menu.Root modal={false}>
        <Menu.Trigger
          render={
            <IconButton aria-label={s.viewOptions} title={s.viewOptions}>
              <SlidersHorizontal aria-hidden="true" />
            </IconButton>
          }
        />
        <Menu.Portal>
          <Menu.Positioner
            className="agent-menu-positioner"
            sideOffset={4}
            align="start"
            collisionPadding={8}
          >
            <Menu.Popup
              render={<MenuSurface className="agent-launcher-menu" />}
            >
              <Menu.Group>
                <Menu.GroupLabel className="agent-menu-group-label">
                  {s.showInRail}
                </Menu.GroupLabel>
                {railDetails.map((detail) => {
                  if ("grouping" in detail && detail.grouping !== grouping)
                    return null;
                  const { id, icon, label } = detail;
                  const disabled =
                    "requires" in detail && hiddenDetails.has(detail.requires);
                  const shown = !hiddenDetails.has(id);
                  return (
                    <Menu.CheckboxItem
                      key={id}
                      nativeButton
                      disabled={disabled}
                      checked={shown && !disabled}
                      onCheckedChange={(checked) => {
                        const next = new Set(hiddenDetails);
                        if (checked) next.delete(id);
                        else next.add(id);
                        onHiddenDetailsChange(next);
                      }}
                      render={
                        <MenuItem
                          leading={icon}
                          trailing={<Check aria-hidden="true" />}
                        />
                      }
                    >
                      {s[label]}
                    </Menu.CheckboxItem>
                  );
                })}
              </Menu.Group>
              {statusGrouping ? null : (
                <>
                  <Menu.Separator className="agent-menu-separator" />
                  <Menu.CheckboxItem
                    nativeButton
                    disabled={filterDisabled}
                    checked={onlyWithAgents}
                    onCheckedChange={onOnlyWithAgentsChange}
                    render={
                      <MenuItem trailing={<Check aria-hidden="true" />} />
                    }
                  >
                    {s.onlyProjectsWithAgents}
                  </Menu.CheckboxItem>
                </>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {statusGrouping ? null : (
        <IconButton
          aria-label={collapseLabel}
          title={collapseLabel}
          disabled={collapseDisabled}
          onClick={onToggleCollapseAll}
        >
          {allCollapsed ? (
            <ChevronsUpDown aria-hidden="true" />
          ) : (
            <ChevronsDownUp aria-hidden="true" />
          )}
        </IconButton>
      )}
    </>
  );
}

export function NewProjectMenu({
  disabled,
  onOpen,
  onClone,
  onGroup,
  sections,
  sessionDisabled,
  groupSessionDisabled,
  onGroupSession,
  onSession,
  returnFocusRef,
  triggerRef,
}: {
  disabled: boolean;
  onOpen: () => void;
  onClone: () => void;
  onGroup: () => void;
  /** Rail sections in rail order; empty groups are skipped. */
  sections: ProjectRailSection[];
  sessionDisabled: (project: AgentProject) => boolean;
  groupSessionDisabled: (group: AgentProjectGroup) => boolean;
  onGroupSession: (
    group: AgentProjectGroup,
    preset: (typeof agentPresets)[number],
  ) => void;
  onSession: (
    project: AgentProject,
    preset: (typeof agentPresets)[number],
  ) => void;
  returnFocusRef: RefObject<HTMLElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const s = useAgentStrings();
  const { settings } = useAppSettings();
  const presets = visibleAgentPresets(settings.hiddenAgentPresets);
  const projectSections = sections.filter(
    (section) => section.projects.length > 0,
  );
  const launcherItem = (
    key: string,
    label: string,
    launchDisabled: boolean,
    launch: (preset: (typeof agentPresets)[number]) => void,
  ) => (
    <Menu.SubmenuRoot
      key={key}
      // Base UI does not pass the root `disabled` to submenus.
      // shortcut: disabling also turns off Escape/outside-press dismissal while a reload runs, close the menu on lock if it bothers users.
      disabled={disabled || launchDisabled}
    >
      <Menu.SubmenuTrigger
        nativeButton
        render={<MenuItem trailing={<ChevronRight />} />}
      >
        {label}
      </Menu.SubmenuTrigger>
      <Menu.Portal>
        <Menu.Positioner
          className="agent-menu-positioner"
          alignOffset={-4}
          collisionPadding={8}
        >
          <Menu.Popup render={<MenuSurface className="agent-launcher-menu" />}>
            {presets.map((preset) => (
              <Menu.Item
                nativeButton
                key={preset.executable}
                render={<MenuItem />}
                onClick={() => launch(preset)}
              >
                {preset.name}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.SubmenuRoot>
  );
  return (
    <Menu.Root
      disabled={disabled}
      modal={false}
      onOpenChange={(open) => {
        if (open) returnFocusRef.current = triggerRef.current;
      }}
    >
      <Menu.Trigger
        ref={triggerRef}
        render={
          <IconButton
            className="agent-add-project"
            aria-label={s.addProject}
            title={s.addProject}
            disabled={disabled}
          >
            <Plus strokeWidth={1.6} />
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
          <Menu.Popup
            render={<MenuSurface className="agent-launcher-menu" />}
            finalFocus={() => !document.querySelector('[aria-modal="true"]')}
          >
            <Menu.SubmenuRoot disabled={projectSections.length === 0}>
              <Menu.SubmenuTrigger
                nativeButton
                render={
                  <MenuItem
                    leading={<SquareTerminal />}
                    trailing={<ChevronRight />}
                  />
                }
              >
                {s.newSession}
              </Menu.SubmenuTrigger>
              <Menu.Portal>
                <Menu.Positioner
                  className="agent-menu-positioner"
                  alignOffset={-4}
                  collisionPadding={8}
                >
                  <Menu.Popup
                    render={<MenuSurface className="agent-launcher-menu" />}
                  >
                    {projectSections.map(({ id, group, projects }, index) => (
                      <Fragment key={id}>
                        {/* Ungrouped projects after a group would read as its members. */}
                        {index > 0 &&
                        (group || projectSections[index - 1].group) ? (
                          <Menu.Separator className="agent-menu-separator" />
                        ) : null}
                        {group ? (
                          <>
                            <div className="agent-menu-group-label">
                              {group.name}
                            </div>
                            {launcherItem(
                              `overview:${group.id}`,
                              s.groupOverview,
                              groupSessionDisabled(group),
                              (preset) => onGroupSession(group, preset),
                            )}
                          </>
                        ) : null}
                        {projects.map((project) =>
                          launcherItem(
                            project.id,
                            project.name,
                            sessionDisabled(project),
                            (preset) => onSession(project, preset),
                          ),
                        )}
                      </Fragment>
                    ))}
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.SubmenuRoot>
            <Menu.Separator className="agent-menu-separator" />
            <Menu.Item
              nativeButton
              disabled={projectSections.length === 0}
              render={<MenuItem leading={<FolderPlus />} />}
              onClick={onGroup}
            >
              {s.newGroup}
            </Menu.Item>
            <Menu.Item
              nativeButton
              render={<MenuItem leading={<Folder />} />}
              onClick={onOpen}
            >
              {s.openRepository}
            </Menu.Item>
            <Menu.Item
              nativeButton
              render={<MenuItem leading={<GitBranch />} />}
              onClick={onClone}
            >
              {s.cloneRepository}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function NewSessionMenu({
  projectName,
  disabled,
  onPreset,
  prominent = false,
  size = "medium",
  returnFocusRef,
  triggerRef,
}: {
  projectName: string;
  disabled: boolean;
  onPreset: (preset: (typeof agentPresets)[number]) => void;
  prominent?: boolean;
  size?: "small" | "medium";
  returnFocusRef: RefObject<HTMLElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const s = useAgentStrings();
  const { settings } = useAppSettings();
  const trigger = triggerRef;
  const label = `${s.newSession} · ${projectName}`;
  const presets = visibleAgentPresets(settings.hiddenAgentPresets);
  return (
    <Menu.Root
      disabled={disabled}
      modal={false}
      onOpenChange={(open) => {
        if (open) returnFocusRef.current = trigger.current;
      }}
    >
      <Menu.Trigger
        ref={trigger}
        render={
          prominent ? (
            <Button variant="primary" startIcon={<Plus />}>
              {s.newSession}
            </Button>
          ) : (
            <IconButton
              size={size}
              className="agent-project-add"
              aria-label={label}
              title={s.newSession}
            >
              <Plus strokeWidth={1.6} />
            </IconButton>
          )
        }
        aria-label={label}
      />
      <Menu.Portal>
        <Menu.Positioner
          className="agent-menu-positioner"
          sideOffset={6}
          align={prominent ? "center" : "start"}
          collisionPadding={8}
        >
          <Menu.Popup
            render={<MenuSurface className="agent-launcher-menu" />}
            finalFocus={() => !document.querySelector('[aria-modal="true"]')}
          >
            {presets.map((preset) => (
              <Menu.Item
                disabled={disabled}
                nativeButton
                key={preset.executable}
                render={<MenuItem />}
                onClick={() => onPreset(preset)}
              >
                {preset.name}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function FavoriteSessionsMenu({
  projectName,
  sessions,
  disabled,
  sessionName,
  returnFocusRef,
  onOpen,
  onRename,
  onRemove,
}: {
  projectName: string;
  sessions: readonly AgentSession[];
  disabled: boolean;
  sessionName: (session: AgentSession) => string;
  returnFocusRef: RefObject<HTMLElement | null>;
  onOpen: (session: AgentSession) => void;
  onRename: (session: AgentSession) => void;
  onRemove: (session: AgentSession) => void;
}) {
  const s = useAgentStrings();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `${s.favoriteSessions} · ${projectName}`;
  const closeThen =
    (action: (session: AgentSession) => void, session: AgentSession) => () => {
      setOpen(false);
      action(session);
    };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) returnFocusRef.current = trigger.current;
        setOpen(next);
      }}
    >
      <Popover.Trigger
        ref={trigger}
        disabled={disabled}
        render={
          <IconButton
            className="agent-favorites-trigger"
            aria-label={label}
            title={s.favoriteSessions}
          >
            <Star strokeWidth={1.6} />
          </IconButton>
        }
      />
      <Popover.Portal>
        <Popover.Positioner
          className="agent-menu-positioner"
          // Below the toolbar border, the same 8px gap as its left padding.
          sideOffset={16}
          align="start"
          collisionPadding={8}
        >
          <Popover.Popup
            render={
              <MenuSurface
                className="agent-favorites-menu"
                role="dialog"
                aria-label={label}
              />
            }
            finalFocus={() => !document.querySelector('[aria-modal="true"]')}
          >
            <div className="agent-menu-group-label">{s.favoriteSessions}</div>
            {sessions.length === 0 ? (
              <EmptyState
                className="agent-favorites-empty"
                description={s.favoriteSessionsEmpty}
                layout="inline"
                size="compact"
              />
            ) : (
              sessions.map((session) => {
                const name = sessionName(session);
                return (
                  <div key={session.id} className="agent-favorite-row">
                    <MenuItem
                      role="button"
                      title={name}
                      leading={
                        <AgentProviderIcon executable={session.executable} />
                      }
                      onClick={closeThen(onOpen, session)}
                    >
                      {name}
                    </MenuItem>
                    <IconButton
                      size="small"
                      aria-label={`${s.rename} · ${name}`}
                      title={s.rename}
                      onClick={closeThen(onRename, session)}
                    >
                      <Pencil aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      className="agent-favorite-remove"
                      size="small"
                      aria-label={`${s.removeSessionFavorite} · ${name}`}
                      title={s.removeSessionFavorite}
                      onClick={() => onRemove(session)}
                    >
                      <X strokeWidth={1.6} aria-hidden="true" />
                    </IconButton>
                  </div>
                );
              })
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
