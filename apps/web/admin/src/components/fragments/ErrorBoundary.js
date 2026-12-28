import { Component } from "react";
import { Button, WarnBox } from "components/publish/parts";

// A screen that cannot be drawn must not take the whole page with it: Home keeps the menu, the running upload
// and the question before the window closes.
class ErrorBoundary extends Component {
  state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <WarnBox title="화면을 표시하지 못했습니다." action={<Button onClick={() => this.setState({ broken: false })}>다시 열기</Button>}>
        올리는 중이던 파일이 있으면 계속 올라갑니다. 다시 열어도 같으면 브라우저 콘솔의 오류를 확인하세요.
      </WarnBox>
    );
  }
}

export default ErrorBoundary;
