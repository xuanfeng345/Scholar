import { Component, type ReactNode } from "react";
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  render() {
    if (this.state.error)
      return (
        <div className="splash">
          <h1>Scholar</h1>
          <p>界面遇到问题，已保存的文献与批注仍保留在本地。</p>
          <pre>{this.state.error}</pre>
          <button onClick={() => location.reload()}>重新载入工作站</button>
        </div>
      );
    return this.props.children;
  }
}
