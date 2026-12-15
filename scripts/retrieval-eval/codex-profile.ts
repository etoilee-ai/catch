// The historical and current experiments restrict shell reads to one isolated trial.
export function codexProfile(dir: string, work: string, vars: Record<string, string>, model: string) {
  const toml = (obj: Record<string, string>) =>
    "{" +
    Object.entries(obj)
      .map(([k, v]) => JSON.stringify(k) + "=" + JSON.stringify(v))
      .join(",") +
    "}";
  const profile = [
    "-c",
    'default_permissions="eval"',
    "-c",
    "permissions.eval.filesystem=" + toml({ ":minimal": "read", [dir]: "read" }),
    "-c",
    "permissions.eval.network.enabled=false",
  ];
  const config = [
    "-c",
    'approval_policy="never"',
    ...profile,
    "-c",
    'model_reasoning_effort="low"',
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    'web_search="disabled"',
    "-c",
    'shell_environment_policy.inherit="none"',
    "-c",
    "shell_environment_policy.set=" + toml(vars),
    "-c",
    "allow_login_shell=false",
    ...["hooks", "plugins", "apps", "memories", "multi_agent", "shell_snapshot"].flatMap((x) => [
      "--disable",
      x,
    ]),
  ];
  const args = [
    "exec",
    "--ignore-user-config",
    "--ignore-rules",
    "--skip-git-repo-check",
    "--ephemeral",
    "--json",
    "-m",
    model,
    "-C",
    work,
    ...config,
    "-",
  ];

  return { profile, args };
}
