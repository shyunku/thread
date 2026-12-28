import { Component } from "react";

import TopBanner from "components/fragments/TopBanner";
import Dashboard from "components/fragments/Dashboard";
import Dialog from "components/fragments/Dialog";
import ErrorBoundary from "components/fragments/ErrorBoundary";
import { DashboardIcon, LogoutIcon, PublishIcon } from "components/fragments/Icons";
import Publish from "components/publish/Publish";
import PublishFlow from "static/js/tuf/flow";
import axios from "axios";

const MENUS = [
  { id: "dashboard", label: "Dashboard", Icon: DashboardIcon },
  { id: "publish", label: "Publish", Icon: PublishIcon },
];

class Home extends Component {
  constructor(props) {
    super(props);

    this.state = {
      selected_menu: "dashboard",
      confirm_logout: false,
    };
    // Lives here, not in the Publish menu: an upload goes on while another menu is open.
    this.flow = new PublishFlow();

    let savedAuthToken = localStorage.getItem("auth_token");
    if (savedAuthToken) {
      // token test
      axios.defaults.headers.common["Authorization"] = `Bearer ${savedAuthToken}`;
      (async () => {
        try {
          await axios.post(`${process.env.REACT_APP_APP_SERVER_ENTRY}/v1/token/test`, {});
        } catch (err) {
          console.log(err.message); // the error itself holds the request with the login token
          const status = err?.response?.status;
          if (status === 401) {
            // token expired
            localStorage.removeItem("auth_token");
          }
        }
      })();
    } else {
      window.location.href = "/signin";
    }
  }

  componentDidMount = () => {
    window.addEventListener("beforeunload", this.askBeforeLeaving);
    window.addEventListener("pagehide", this.leave);
  };

  componentWillUnmount = () => {
    window.removeEventListener("beforeunload", this.askBeforeLeaving);
    window.removeEventListener("pagehide", this.leave);
  };

  // The browser asks before it closes the window over an upload; then the upload is deleted.
  askBeforeLeaving = (e) => {
    if (!this.flow.holdsUpload) return;
    e.preventDefault();
    e.returnValue = "";
  };

  leave = () => this.flow.leave();

  selectMenu = (menu) => {
    this.setState({
      selected_menu: menu,
    });
  };

  logout = () => {
    if (this.flow.holdsUpload) this.setState({ confirm_logout: true });
    else this.signOut();
  };

  signOut = async () => {
    this.setState({ confirm_logout: false });
    await this.flow.signOut();
    localStorage.removeItem("auth_token");
    window.location.href = "/signin";
  };

  render() {
    const { selected_menu, confirm_logout } = this.state;

    return (
      <div className="page home">
        <TopBanner />
        <div className="body">
          <div className="sidebar">
            {MENUS.map(({ id, label, Icon }) => (
              <button
                type="button"
                className={"menu-item" + (id === selected_menu ? " selected" : "")}
                aria-current={id === selected_menu ? "page" : undefined}
                key={id}
                onClick={() => this.selectMenu(id)}
              >
                <Icon />
                {label}
              </button>
            ))}
            <div className="foot">
              <span className="avatar">A</span>
              <span className="who">
                admin<small>관리자</small>
              </span>
              <button type="button" className="logout" onClick={this.logout}>
                <LogoutIcon />
                Logout
              </button>
            </div>
          </div>
          <div className="content" key={selected_menu}>
            <ErrorBoundary>
              {selected_menu === "publish" ? (
                <Publish flow={this.flow} onSignIn={this.signOut} />
              ) : (
                <Dashboard onOpenPublish={() => this.selectMenu("publish")} />
              )}
            </ErrorBoundary>
          </div>
        </div>
        {confirm_logout && (
          <Dialog title="올리던 것을 지우고 로그아웃할까요?" onClose={() => this.setState({ confirm_logout: false })}>
            <p>
              서버의 임시 영역에 올린 파일을 지웁니다. 아직 게시하지 않았으므로 게시본은 바뀌지 않습니다. 다시 하려면 폴더를
              처음부터 올려야 합니다.
            </p>
            <div className="actions">
              <button type="button" className="sbtn ghost" onClick={() => this.setState({ confirm_logout: false })}>
                취소
              </button>
              <button type="button" className="sbtn danger" onClick={this.signOut}>
                지우고 로그아웃
              </button>
            </div>
          </Dialog>
        )}
      </div>
    );
  }
}

export default Home;
