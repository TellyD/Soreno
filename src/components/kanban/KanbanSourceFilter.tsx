import { kanbanSourceFilters, type KanbanSource } from "../../domain/kanban";
import { useI18n } from "../../i18n";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";

export function KanbanSourceFilter({
  value,
  onChange,
}: {
  value: KanbanSource;
  onChange: (source: KanbanSource) => void;
}) {
  const { t } = useI18n();
  return (
    <SegmentedControl
      aria-label={t("kanban.source.label")}
      className="kanban-board-tabs"
    >
      {kanbanSourceFilters.map((source) => (
        <SegmentedControlItem
          key={source}
          onClick={() => onChange(source)}
          selected={value === source}
        >
          {t(`kanban.source.${source}`)}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
