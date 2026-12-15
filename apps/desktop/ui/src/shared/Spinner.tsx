import "./Spinner.css";

/** A small turning ring for a short wait in place, such as a search updating; `label` is read aloud. */
export function Spinner({ label }: { label?: string }) {
  return (
    <span
      className="spinner"
      role={label === undefined ? undefined : "status"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
    >
      {label !== undefined && <span className="visually-hidden">{label}</span>}
      <span className="spinner-ring" aria-hidden="true" />
    </span>
  );
}
