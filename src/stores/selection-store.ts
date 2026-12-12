"use client";

import { create } from "zustand";
import type { PoiDto, CandidateDto } from "@/types";

/** 选址工作台共享状态：地图、列表、详情从同一状态派生。 */
interface SelectionState {
  pois: PoiDto[];
  candidates: CandidateDto[];
  selectedPoiId: string | null;
  selectedCandidateId: string | null;
  categoryFilter: string | null; // null = 全部
  setPois: (pois: PoiDto[]) => void;
  setCandidates: (c: CandidateDto[]) => void;
  selectPoi: (id: string | null) => void;
  selectCandidate: (id: string | null) => void;
  setCategoryFilter: (c: string | null) => void;
  visiblePois: () => PoiDto[];
}

export const useSelectionStore = create<SelectionState>((set, get) => ({
  pois: [],
  candidates: [],
  selectedPoiId: null,
  selectedCandidateId: null,
  categoryFilter: null,
  setPois: (pois) => set({ pois }),
  setCandidates: (candidates) => set({ candidates }),
  selectPoi: (selectedPoiId) => set({ selectedPoiId }),
  selectCandidate: (selectedCandidateId) => set({ selectedCandidateId }),
  setCategoryFilter: (categoryFilter) =>
    set((s) => ({
      categoryFilter,
      selectedPoiId:
        s.selectedPoiId && categoryFilter && s.pois.find((p) => p.id === s.selectedPoiId)?.category !== categoryFilter
          ? null
          : s.selectedPoiId,
    })),
  visiblePois: () => {
    const { pois, categoryFilter } = get();
    return categoryFilter ? pois.filter((p) => p.category === categoryFilter) : pois;
  },
}));