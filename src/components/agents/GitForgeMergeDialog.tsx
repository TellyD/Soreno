import { AlertTriangle } from "lucide-react";
import type { ForgeMergeMethod, ForgeRequestDetail } from "../../domain/forge";
import { ConfirmationDialog } from "../ui/ConfirmationDialog";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { useGitStrings } from "./gitStrings";

type ForgeMerge = { number: number; headOid: string; method: ForgeMergeMethod };

export function GitForgeMergeDialog({
  merge,
  detail,
  fresh,
  acting,
  unverifiedChecks,
  onMethodChange,
  onCancel,
  onConfirm,
}: {
  merge: ForgeMerge;
  detail: ForgeRequestDetail;
  fresh: boolean;
  acting: boolean;
  unverifiedChecks: "failure" | "pending" | null;
  onMethodChange: (method: ForgeMergeMethod) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const s = useGitStrings();
  return (
    <ConfirmationDialog
      title={s.forgeMergeTitle(merge.number)}
      confirmVariant="primary"
      description={s.forgeMergeDescription(
        detail.sourceBranch,
        detail.targetBranch,
        detail.deleteSourceBranch,
      )}
      cancelLabel={s.cancel}
      closeLabel={s.cancel}
      confirmLabel={
        unverifiedChecks ? s.forgeMergeUnverifiedConfirm : s.forgeMerge
      }
      confirmPending={acting}
      cancelDisabled={acting}
      // shortcut: a dialog left open while the request turns draft/conflicting/closed (same head) stays confirmable; the forge refuses that merge. Reapply mergeBlockers here if users hit it.
      confirmDisabled={acting || !fresh || detail.headOid !== merge.headOid}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      {unverifiedChecks ? (
        <div className="git-forge-merge-warning" role="note">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{s.forgeMergeUnverified(unverifiedChecks)}</span>
        </div>
      ) : null}
      {detail.mergeMethods.length > 1 ? (
        <SegmentedControl
          className="git-forge-merge-methods"
          aria-label={s.forgeMergeMethod}
        >
          {detail.mergeMethods.map((method) => (
            <SegmentedControlItem
              key={method}
              selected={merge.method === method}
              onClick={() => onMethodChange(method)}
            >
              {s.forgeMergeMethods[method]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      ) : null}
    </ConfirmationDialog>
  );
}
