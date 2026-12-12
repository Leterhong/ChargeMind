"use client";

import { create } from "zustand";
import { api } from "@/lib/api-client";
import type { ModelConfigDto } from "@/types";

/** 模型配置状态：仅保存服务端脱敏视图，密钥永不进入前端状态。 */
interface ModelState {
  configs: ModelConfigDto[];
  activeConfigId: string | null;
  loaded: boolean;
  load: () => Promise<void>;
  setActive: (id: string | null) => void;
}

export const useModelStore = create<ModelState>((set) => ({
  configs: [],
  activeConfigId: null,
  loaded: false,
  load: async () => {
    const configs = await api.get<ModelConfigDto[]>("/api/model-config");
    set((s) => ({
      configs,
      loaded: true,
      activeConfigId:
        s.activeConfigId && configs.some((c) => c.id === s.activeConfigId && c.enabled)
          ? s.activeConfigId
          : (configs.find((c) => c.enabled)?.id ?? null),
    }));
  },
  setActive: (activeConfigId) => set({ activeConfigId }),
}));