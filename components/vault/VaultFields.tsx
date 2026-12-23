"use client";

import { useState } from "react";

export type VaultKind = "card" | "login" | "secret";

function SecretPasswordInput({
  name,
  required,
  inputMode,
  inputClassName,
  label,
}: {
  name: string;
  required?: boolean;
  inputMode?: "numeric" | "text";
  inputClassName: string;
  label: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative flex items-center">
      <input
        name={name}
        type={visible ? "text" : "password"}
        inputMode={inputMode}
        required={required}
        autoComplete="off"
        spellCheck={false}
        className={`${inputClassName} w-full pr-14`}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? `隐藏${label}` : `显示${label}`}
        aria-pressed={visible}
        className="absolute right-1 rounded px-2 py-0.5 text-xs text-[var(--pb-muted)] hover:bg-[var(--pb-hover)] hover:text-[var(--pb-ink)]"
      >
        {visible ? "隐藏" : "显示"}
      </button>
    </div>
  );
}

/** Secret input fields for one vault item kind. Inputs are never prefilled with existing secrets. */
export function VaultFields({
  kind,
  host,
  inputClassName = "rounded border border-[var(--pb-line)] bg-[var(--pb-field)] px-2 py-1 text-sm",
}: {
  kind: VaultKind;
  host?: string;
  inputClassName?: string;
}) {
  const off = { autoComplete: "off", spellCheck: false } as const;
  if (kind === "card") {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          卡号
          <input name="number" inputMode="numeric" required className={inputClassName} {...off} />
        </label>
        <label className="grid gap-1 text-sm">
          有效期（MM/YY）
          <input name="exp" placeholder="08/29" required className={inputClassName} {...off} />
        </label>
        <label className="grid gap-1 text-sm">
          安全码（CVV）
          <SecretPasswordInput name="cvv" inputMode="numeric" inputClassName={inputClassName} label="安全码" />
        </label>
        <label className="grid gap-1 text-sm">
          持卡人
          <input name="holder" className={inputClassName} {...off} />
        </label>
      </div>
    );
  }
  if (kind === "login") {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          登录网址
          <input name="url" defaultValue={host} required className={inputClassName} {...off} />
        </label>
        <label className="grid gap-1 text-sm">
          账号
          <input name="username" required className={inputClassName} {...off} />
        </label>
        <label className="grid gap-1 text-sm sm:col-span-2">
          密码
          <SecretPasswordInput name="password" required inputClassName={inputClassName} label="密码" />
        </label>
      </div>
    );
  }
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">
        名字（如 DEEPSEEK_API_KEY）
        <input name="name" required className={inputClassName} {...off} />
      </label>
      <label className="grid gap-1 text-sm">
        值
        <SecretPasswordInput name="value" required inputClassName={inputClassName} label="密钥值" />
      </label>
    </div>
  );
}

export function fieldsOf(form: HTMLFormElement, kind: VaultKind): Record<string, string> {
  const data = new FormData(form);
  const pick = (...names: string[]) => Object.fromEntries(names.map((n) => [n, String(data.get(n) ?? "")]));
  if (kind === "card") return pick("number", "exp", "cvv", "holder");
  if (kind === "login") return pick("url", "username", "password");
  return pick("name", "value");
}
