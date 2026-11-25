import type { ReactNode } from "react";

export type Theme = "light" | "dark" | "system"

export interface ThemeProviderProps{
    children: ReactNode;
}

export interface ThemeContextType {
    theme: Theme;
    setTheme: (theme: Theme) => void;
    isDark: boolean;
}