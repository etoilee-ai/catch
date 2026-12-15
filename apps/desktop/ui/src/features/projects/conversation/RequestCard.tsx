import { useRef, useState } from "react";
import { useApi, type ChatRequest } from "../../../api";
import { ActionFailure } from "./ActionFailure";
import { useMessages } from "../../../lib/i18n";
import { Button } from "../../../shared/Button";
import { MoreMenu } from "../../../shared/MoreMenu";
import { messages } from "./messages";

type Property = {
  type?: string;
  title?: string;
  description?: string;
  default?: unknown;
  enum?: string[];
  enumNames?: string[];
  oneOf?: { const: string; title?: string }[];
  items?: { enum?: string[]; anyOf?: { const: string; title?: string }[] };
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
};
type FormSchema = { properties?: Record<string, Property>; required?: string[] };

export function RequestCard({ request, runtimeId }: { request: ChatRequest; runtimeId: string }) {
  const api = useApi();
  const t = useMessages(messages);
  // Which answer is on its way: its button turns, the others wait.
  const [answering, setAnswering] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const schema: FormSchema = request.schema ? JSON.parse(request.schema) : {};
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(
      Object.entries(schema.properties ?? {})
        .filter(([, p]) => p.default !== undefined || p.type === "boolean")
        .map(([key, p]) => [key, p.default ?? false]),
    ),
  );
  const running = useRef(false);
  const answer = async (value: unknown, key: string) => {
    // Guarded within the press: a second click before React renders sends nothing.
    if (running.current) return;
    running.current = true;
    setAnswering(key);
    setFailure(null);
    try {
      await api.chatRespond(runtimeId, request.id, JSON.stringify(value));
    } catch (cause) {
      setFailure({ error: cause });
    } finally {
      running.current = false;
      setAnswering(null);
    }
  };
  if (request.kind === "permission") {
    return (
      <section className="chat-request chat-permission" aria-label={t.approve}>
        {request.title && (
          <p className="chat-permission-target" tabIndex={0}>
            {request.title}
          </p>
        )}
        <ActionFailure failure={failure} />
        <PermissionActions choices={request.choices} answering={answering} answer={answer} />
      </section>
    );
  }
  const supported = Object.values(schema.properties ?? {}).every(
    (p) =>
      ["string", "boolean", "number", "integer", "array"].includes(p.type ?? "") &&
      (p.type !== "array" || !!p.items?.enum || !!p.items?.anyOf),
  );
  return (
    <section className="chat-request" aria-label={t.question}>
      <strong>{t.question}</strong>
      <p>{request.title}</p>
      <ActionFailure failure={failure} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void answer({ action: "accept", content: values }, "submit");
        }}
      >
        {supported ? (
          Object.entries(schema.properties ?? {}).map(([name, property]) => (
            <Field
              key={name}
              name={name}
              property={property}
              value={values[name]}
              required={schema.required?.includes(name) ?? false}
              change={(value) =>
                setValues((old) => {
                  const next = { ...old };
                  const optional = !schema.required?.includes(name);
                  if (
                    value === undefined ||
                    (optional && (value === "" || (Array.isArray(value) && value.length === 0)))
                  )
                    delete next[name];
                  else next[name] = value;
                  return next;
                })
              }
            />
          ))
        ) : (
          <p>{t.unsupportedForm}</p>
        )}
        <div className="chat-actions">
          <Button
            variant="primary"
            type="submit"
            pending={answering === "submit"}
            disabled={answering !== null || !supported}
          >
            {t.submit}
          </Button>
          <Button
            variant="ghost"
            pending={answering === "decline"}
            disabled={answering !== null}
            onClick={() => void answer({ action: "decline" }, "decline")}
          >
            {t.decline}
          </Button>
        </div>
      </form>
    </section>
  );
}

function PermissionActions({
  choices,
  answering,
  answer,
}: {
  choices: ChatRequest["choices"];
  answering: string | null;
  answer: (value: unknown, key: string) => Promise<void>;
}) {
  const t = useMessages(messages);
  const affectsFutureRequests = (choice: ChatRequest["choices"][number]) =>
    choice.kind === "allow_always" || choice.kind === "reject_always";
  const immediate = choices.filter((choice) => !affectsFutureRequests(choice));
  const select = (optionId: string) =>
    void answer({ outcome: { outcome: "selected", optionId } }, `option:${optionId}`);
  const deferred = choices.filter(affectsFutureRequests).map((choice) => ({
    id: choice.id,
    label: choice.name,
    onSelect: () => select(choice.id),
  }));
  const label = (choice: ChatRequest["choices"][number]) => {
    // An agent can use the label to describe scope. Translate only plain decisions.
    const name = choice.name.trim().toLowerCase().replace(/\s+/g, " ");
    if (choice.kind === "allow_once" && /^(yes|allow|approve|accept)( once)?$/.test(name)) {
      return t.allowPermissionOnce;
    }
    if (choice.kind === "reject_once" && /^(no|deny|decline|reject)( once)?$/.test(name)) return t.decline;
    return choice.name;
  };
  return (
    <div className="chat-permission-actions">
      <span className="chat-permission-status">{t.permissionPending}</span>
      <div className="chat-actions">
        {immediate.map((choice) => (
          <Button
            key={choice.id}
            small
            pending={answering === `option:${choice.id}`}
            disabled={answering !== null}
            onClick={() => select(choice.id)}
          >
            {label(choice)}
          </Button>
        ))}
        <MoreMenu
          label={t.morePermissionOptions}
          floating
          disabled={answering !== null}
          items={[
            ...deferred,
            ...(deferred.length ? ["divider" as const] : []),
            {
              label: t.cancelRequest,
              onSelect: () => void answer({ outcome: { outcome: "cancelled" } }, "cancel"),
            },
          ]}
        />
      </div>
    </div>
  );
}

function Field({
  name,
  property: p,
  value,
  required,
  change,
}: {
  name: string;
  property: Property;
  value: unknown;
  required: boolean;
  change: (value: unknown) => void;
}) {
  const choices =
    p.oneOf?.map((o) => ({ value: o.const, label: o.title ?? o.const })) ??
    p.enum?.map((v, i) => ({ value: v, label: p.enumNames?.[i] ?? v }));
  return (
    <label className="chat-field">
      <span>
        {p.title ?? name}
        {required ? " *" : ""}
      </span>
      {p.description && <small>{p.description}</small>}
      {p.type === "boolean" ? (
        <input type="checkbox" checked={value === true} onChange={(e) => change(e.target.checked)} />
      ) : p.type === "array" ? (
        <select
          multiple
          value={Array.isArray(value) ? value : []}
          required={required}
          onChange={(e) => change(Array.from(e.target.selectedOptions, (o) => o.value))}
        >
          {(
            p.items?.anyOf?.map((o) => ({ value: o.const, label: o.title ?? o.const })) ??
            p.items?.enum?.map((v) => ({ value: v, label: v }))
          )?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : choices ? (
        <select
          required={required}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => change(e.target.value)}
        >
          <option value="" disabled={required} />
          {choices.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={p.type === "number" || p.type === "integer" ? "number" : "text"}
          value={typeof value === "string" || typeof value === "number" ? value : ""}
          required={required}
          min={p.minimum}
          max={p.maximum}
          minLength={p.minLength}
          maxLength={p.maxLength}
          step={p.type === "integer" ? 1 : "any"}
          onChange={(e) =>
            change(
              p.type === "number" || p.type === "integer"
                ? Number.isFinite(e.target.valueAsNumber)
                  ? e.target.valueAsNumber
                  : undefined
                : e.target.value,
            )
          }
        />
      )}
    </label>
  );
}
