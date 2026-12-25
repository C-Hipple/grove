/**
 * What the user types to run this CLI, for help and hints. The desktop app's launchers are named
 * `t3` and set T3CODE_CLI_PATH; every other install is `grove`.
 */
export const cliName = (env: NodeJS.ProcessEnv = process.env): "grove" | "t3" =>
  env.T3CODE_CLI_PATH?.trim() ? "t3" : "grove";
