import { Select } from "./Select";
import "./TimeSelect.css";

// House selects instead of `type="time"`, whose native picker the webview cannot style.
const twoDigitOptions = (count: number) =>
  Array.from({ length: count }, (_, value) => {
    const label = String(value).padStart(2, "0");
    return { value: label, label };
  });
const hourOptions = twoDigitOptions(24);
const minuteOptions = twoDigitOptions(60);

/** An `HH:MM` time picked as an hour and a minute. */
export function TimeSelect({
  id,
  value,
  hourLabel,
  minuteLabel,
  onChange,
}: {
  /** Given to the hour select, for an outer label. */
  id?: string;
  value: string;
  hourLabel: string;
  minuteLabel: string;
  onChange: (value: string) => void;
}) {
  return (
    <span className="app-time-select">
      <Select
        id={id}
        size="small"
        aria-label={hourLabel}
        value={value.slice(0, 2)}
        options={hourOptions}
        popupClassName="app-time-select-popup"
        onValueChange={(hour) => onChange(`${hour}:${value.slice(3)}`)}
      />
      <span aria-hidden="true">:</span>
      <Select
        size="small"
        aria-label={minuteLabel}
        value={value.slice(3)}
        options={minuteOptions}
        popupClassName="app-time-select-popup"
        onValueChange={(minute) => onChange(`${value.slice(0, 2)}:${minute}`)}
      />
    </span>
  );
}
