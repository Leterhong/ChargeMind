/**
 * 统一空间智能分析引擎（V2.4）。
 *
 * 分层：
 * - geo       坐标系/距离/点面关系/空间索引（纯函数）
 * - grid      格网生成
 * - coverage  多半径覆盖（并集/重叠/未覆盖）
 * - density   网格密度与需求代理热点
 * - competition 空间竞争
 * - blindspots 盲区识别与潜力分级
 * - opportunity 机会评分（可配置权重/置信度/公式）
 *
 * 设计原则：引擎本身**不访问数据库**，输入输出均为纯数据，便于单测与复用；
 * 数据装载、缓存、任务与落库在 `services/spatial-engine-service.ts`。
 */
export * from "./types";
export * from "./geo";
export * from "./grid";
export * from "./config";
export * from "./coverage";
export * from "./density";
export * from "./competition";
export * from "./blindspots";
export * from "./opportunity";
