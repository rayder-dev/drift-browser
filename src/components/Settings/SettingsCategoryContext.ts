import { createContext } from "react";

import { DEFAULT_CATEGORY } from "./categories";

export const SettingsCategoryContext = createContext<string>(DEFAULT_CATEGORY);
