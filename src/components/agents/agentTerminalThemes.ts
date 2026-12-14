import type { AppTheme } from "../../domain/theme";
import type { AgentTerminalTheme } from "./agentGridPalette";

// background/foreground mirror --terminal-bg/--terminal-text in App.css; ANSI colors reuse the theme's own tokens.
export const agentTerminalThemes: Record<AppTheme, AgentTerminalTheme> = {
  // shortcut: ANSI colors are tuned as text, so default text on blue or brightBlack backgrounds is low contrast, add a minimum-contrast pass if agents use those backgrounds.
  dark: {
    background: "#282c34",
    foreground: "#d7dae0",
    cursor: "#d7dae0",
    black: "#3e4451",
    red: "#e06c75",
    green: "#a3c78c",
    yellow: "#d19a66",
    blue: "#61afef",
    magenta: "#c7a0df",
    cyan: "#8ec6c9",
    white: "#abb2bf",
    brightBlack: "#8d96a8",
    brightRed: "#e2727b",
    brightGreen: "#57c878",
    brightYellow: "#e5b77a",
    brightBlue: "#7bc0ff",
    brightMagenta: "#c7a0df",
    brightCyan: "#8ec6c9",
    brightWhite: "#e6efff",
  },
  light: {
    background: "#ffffff",
    foreground: "#363832",
    cursor: "#363832",
    black: "#363832",
    red: "#c24135",
    green: "#3d7a37",
    yellow: "#98680a",
    blue: "#2f5ec4",
    magenta: "#8b3fa8",
    cyan: "#16758a",
    white: "#d9d8d3",
    brightBlack: "#777f8e",
    brightRed: "#d4574b",
    brightGreen: "#4a8f43",
    brightYellow: "#b07c12",
    brightBlue: "#4273d8",
    brightMagenta: "#a24fc1",
    brightCyan: "#1f8aa1",
    brightWhite: "#ffffff",
  },
};
