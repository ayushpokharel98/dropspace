/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useEffect, useState } from "react";
import type { Theme, ThemeContextType, ThemeProviderProps } from "../../types/ThemeType"

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const ThemeProvider = ({ children }: ThemeProviderProps) => {
    const [theme, setTheme] = useState<Theme>(() => {
        const savedTheme = localStorage.getItem("theme");

        if (
            savedTheme === "light" ||
            savedTheme === "dark" ||
            savedTheme === "system"
        ) {
            return savedTheme;
        }

        return "system";
    });

    const [systemDark, setSystemDark] = useState(() =>
        window.matchMedia("(prefers-color-scheme: dark)").matches
    );

    const isDark = theme === "dark" || (theme === "system" && systemDark);

    useEffect(() => {
        const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

        const handleChange = (event: MediaQueryListEvent) => {
            setSystemDark(event.matches);
        };

        mediaQuery.addEventListener("change", handleChange);

        return () => {
            mediaQuery.removeEventListener("change", handleChange)
        }
    }, []);

    useEffect(() => {
        document.documentElement.classList.toggle("dark", isDark);

        localStorage.setItem("theme", theme);
    }, [theme, isDark]);

    return (
        <ThemeContext.Provider
            value={{ theme, setTheme, isDark }}
        >
            {children}
        </ThemeContext.Provider>
    )
}

export const useTheme = () => {
    const context = useContext(ThemeContext);

    if(!context){
        throw new Error("useTheme must be used within ThemeProvider");
    }

    return context;
}