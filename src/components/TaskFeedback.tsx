/** Keep actionable feedback visible and diagnostic detail available on demand. */
export function TaskFeedback({ error }: { error: string }) {
  const message = /引文|引用|原文编号|数字无法|型号或变量/.test(error)
    ? "这次回答的引用未对齐，请重新生成。"
    : /截断|输出长度|章节不完整/.test(error)
      ? "回答尚未完成，可重试或调高输出长度。"
      : /401|403|认证|密钥无效/.test(error)
        ? "模型认证失败，请检查连接设置。"
        : /取消/.test(error)
          ? "任务已取消。"
          : /503|502|429|超时|连接|网络/.test(error)
            ? "模型暂时无法响应，请稍后重试。"
            : "本次处理未完成。";
  return (
    <div className="task-feedback" role="alert">
      <p>{message}</p>
      <details>
        <summary>查看详情</summary>
        <p>{error}</p>
      </details>
    </div>
  );
}
