import { Component } from "react";
import packageJson from "../../../package.json";

class TopBanner extends Component {
  goHome = () => {
    window.location.href = "/";
  };

  render() {
    return (
      <div className="topbar">
        <div className="logo" onClick={this.goHome}>
          <img src={process.env.PUBLIC_URL + "/logo192.png"} alt="" width="26" height="26" />
          <span className="name">Thread</span>
        </div>
        <span className="pill">Admin</span>
        <span className="version">{packageJson.version}</span>
      </div>
    );
  }
}

export default TopBanner;
