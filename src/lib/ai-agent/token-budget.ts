import { AppError } from "@/lib/errors";

/**
 * Phase 1.1 Closure：阶段输出预算只做“向下取小”，绝不把用户模型配置的 maxTokens 向上抬高。
 *
 * 三个概念必须分开：
 * - modelMaxTokens：用户模型配置的硬上限；
 * - stageRequestedTokens：当前阶段希望使用的输出预算；
 * - effectiveMaxTokens：真正传给模型的 maxTokens = min(modelMaxTokens, stageRequestedTokens)。
 *
 * 若有效预算低于阶段最低可解析预算，调用前直接失败，不消耗 Token。
 */
export interface StageOutputBudgetInput {
  stageName: string;
  modelMaxTokens: number;
  stageRequestedTokens: number;
  stageMinimumTokens: number;
}

export interface StageOutputBudget {
  stageName: string;
  modelMaxTokens: number;
  stageRequestedTokens: number;
  stageMinimumTokens: number;
  effectiveMaxTokens: number;
  limitedByModelConfig: boolean;
}

export function resolveStageOutputBudget(input: StageOutputBudgetInput): StageOutputBudget {
  const { stageName } = input;
  if (!Number.isFinite(input.modelMaxTokens) || input.modelMaxTokens <= 0) {
    throw new AppError("MODEL_OUTPUT_BUDGET_INVALID", `${stageName} 的模型配置 maxTokens 无效，拒绝调用模型`, 409);
  }
  if (!Number.isFinite(input.stageRequestedTokens) || input.stageRequestedTokens <= 0) {
    throw new AppError("MODEL_OUTPUT_BUDGET_INVALID", `${stageName} 的阶段输出预算无效`, 500);
  }
  if (!Number.isFinite(input.stageMinimumTokens) || input.stageMinimumTokens < 0) {
    throw new AppError("MODEL_OUTPUT_BUDGET_INVALID", `${stageName} 的阶段最低输出预算无效`, 500);
  }

  const modelMaxTokens = Math.floor(input.modelMaxTokens);
  const stageRequestedTokens = Math.floor(input.stageRequestedTokens);
  const effectiveMaxTokens = Math.min(modelMaxTokens, stageRequestedTokens);
  if (effectiveMaxTokens < input.stageMinimumTokens) {
    throw new AppError(
      "MODEL_OUTPUT_BUDGET_TOO_LOW",
      `${stageName} 需要至少 ${input.stageMinimumTokens} 输出 tokens，当前模型配置上限为 ${modelMaxTokens}；请在模型配置中提高 maxTokens，系统不会暗中突破配置`,
      422,
      { stageName, modelMaxTokens, stageMinimumTokens: input.stageMinimumTokens },
    );
  }

  return {
    stageName,
    modelMaxTokens,
    stageRequestedTokens,
    stageMinimumTokens: input.stageMinimumTokens,
    effectiveMaxTokens,
    limitedByModelConfig: effectiveMaxTokens < stageRequestedTokens,
  };
}
