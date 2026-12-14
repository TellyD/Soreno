import type { AppTheme } from "../../domain/theme";
import type { AgentTerminalTheme } from "./agentGridPalette";

// background/foreground mirror --terminal-bg/--terminal-text in App.css.
export const agentTerminalThemes: Record<AppTheme, AgentTerminalTheme> = {
  // shortcut: ANSI colors are tuned as text, so default text on blue or brightBlack backgrounds is low contrast, add a minimum-contrast pass if agents use those backgrounds.
  dark: {
    background: "#282c34",
    foreground: "#d7dae0",
    cursor: "#d7dae0",
    black: "#3f4451",
    red: "#e06c75",
    green: "#98c379",
    yellow: "#e5c07b",
    blue: "#61afef",
    magenta: "#c678dd",
    cyan: "#56b6c2",
    white: "#d7dae0",
    brightBlack: "#7f848e",
    brightRed: "#ef8891",
    brightGreen: "#a9d18b",
    brightYellow: "#f0d197",
    brightBlue: "#7cc0f5",
    brightMagenta: "#d595e6",
    brightCyan: "#6ccad5",
    brightWhite: "#ffffff",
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
