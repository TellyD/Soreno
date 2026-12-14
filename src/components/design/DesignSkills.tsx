import { Search, Sparkles } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listDesignOmpSkills } from "../../data/designApi";
import { filterSkills, type SkillSummary } from "../../domain/skills";
import { useBackendErrorFormatter } from "../../hooks/useBackendErrorFormatter";
import { useI18n } from "../../i18n";
import { FormCheckboxRow, FormDialog } from "../agents/AgentForms";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { LoadingState } from "../ui/LoadingState";
import "./DesignSkills.css";

export function DesignSkills({
  projectId,
  value,
  onChange,
  disabled = false,
  compact = false,
}: {
  projectId: string | null;
  value: string[];
  onChange: (skills: string[]) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<string[] | null>(null);
  // Applying can disable the trigger (launch restart) before the dialog returns focus to it.
  const refocusRef = useRef(false);
  useEffect(() => {
    if (draft || disabled || !refocusRef.current) return;
    refocusRef.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) triggerRef.current?.focus();
  }, [draft, disabled]);
  const trigger = {
    ref: triggerRef,
    disabled,
    "aria-haspopup": "dialog",
    onClick: () => setDraft(value),
  } as const;
  const label = t("design.skills.button", { count: value.length });

  return (
    <>
      {compact ? (
        <IconButton
          {...trigger}
          size="small"
          selected={value.length > 0}
          aria-label={label}
          title={label}
        >
          <Sparkles aria-hidden="true" />
        </IconButton>
      ) : (
        <div className="design-dialog-connect">
          <div className="design-skills-summary">
            <span className="design-dialog-label">
              {t("design.skills.label")}
            </span>
            <p className="agent-form-hint" id={id}>
              {value.length ? value.join(", ") : t("design.skills.none")}
            </p>
          </div>
          <Button {...trigger} size="small" aria-describedby={id}>
            {value.length ? t("design.edit") : t("design.skills.choose")}
          </Button>
        </div>
      )}
      {draft &&
        createPortal(
          <FormDialog
            title={t("design.skills.label")}
            submitLabel={t("design.skills.apply")}
            busy={false}
            submitDisabled={
              disabled ||
              (draft.length === value.length &&
                draft.every((name) => value.includes(name)))
            }
            returnFocusRef={triggerRef}
            onCancel={() => setDraft(null)}
            onSubmit={() => {
              refocusRef.current = true;
              onChange(draft);
              setDraft(null);
            }}
          >
            <p className="agent-form-hint">{t("design.skills.hint")}</p>
            <SkillsPicker
              key={projectId}
              projectId={projectId}
              saved={value}
              selected={draft}
              onChange={setDraft}
            />
            {compact ? (
              <p className="agent-form-hint">{t("design.launchRestart")}</p>
            ) : null}
          </FormDialog>,
          document.body,
        )}
    </>
  );
}

function SkillsPicker({
  projectId,
  saved,
  selected,
  onChange,
}: {
  projectId: string | null;
  saved: string[];
  selected: string[];
  onChange: (skills: string[]) => void;
}) {
  const { t } = useI18n();
  const formatError = useBackendErrorFormatter();
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [listed, setListed] = useState<
    SkillSummary[] | { error: unknown } | null
  >(null);
  useEffect(() => {
    let current = true;
    listDesignOmpSkills(projectId).then(
      (skills) => {
        if (current) setListed(skills);
      },
      (error: unknown) => {
        if (current) setListed({ error });
      },
    );
    return () => {
      current = false;
    };
  }, [projectId, attempt]);

  const skills = Array.isArray(listed) ? listed : [];
  // Keep unavailable selections visible even after unchecking, until Apply.
  const missing = saved.filter(
    (name) => !skills.some((skill) => skill.name === name),
  );
  const shown = filterSkills(
    missing.length
      ? [
          ...missing.map((name) => ({
            name,
            description: Array.isArray(listed)
              ? t("design.skills.missing")
              : null,
          })),
          ...skills,
        ]
      : skills,
    query,
  );

  return (
    <>
      <Input
        type="search"
        startIcon={<Search aria-hidden="true" />}
        aria-label={t("design.skills.search")}
        placeholder={t("design.skills.search")}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      />
      {!listed ? (
        <LoadingState>{t("design.skills.loading")}</LoadingState>
      ) : "error" in listed ? (
        <p className="agent-form-hint design-dialog-connect" data-tone="error">
          <span>
            {t("design.skills.unavailable")} {formatError(listed.error)}
          </span>
          <Button
            size="small"
            onClick={() => {
              setListed(null);
              setAttempt(attempt + 1);
            }}
          >
            {t("design.skills.retry")}
          </Button>
        </p>
      ) : null}
      {listed && shown.length > 0 ? (
        <div
          className="agent-group-projects"
          role="group"
          aria-label={t("design.skills.label")}
        >
          {shown.map(({ name, description }) => (
            <FormCheckboxRow
              key={name}
              title={description ?? undefined}
              checked={selected.includes(name)}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...selected, name]
                    : selected.filter((item) => item !== name),
                )
              }
            >
              <strong>{name}</strong>
              {description ? (
                <small data-missing={missing.includes(name) || undefined}>
                  {description}
                </small>
              ) : null}
            </FormCheckboxRow>
          ))}
        </div>
      ) : Array.isArray(listed) ? (
        <p className="agent-form-hint" role="status">
          {t("design.skills.empty")}
        </p>
      ) : null}
      <p className="agent-form-hint" role="status">
        {selected.length
          ? t("design.skills.count", { count: selected.length })
          : t("design.skills.none")}
      </p>
    </>
  );
}
