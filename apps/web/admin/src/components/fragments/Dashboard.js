import { Component } from "react";
import axios from "axios";
import util from "static/js/util";
import { formatDate } from "static/js/format";
import tuf from "static/js/tuf/api";
import { earliestExpiry, newestVersion } from "static/js/tuf/view";

class Dashboard extends Component {
  constructor(props) {
    super(props);

    this.state = {
      published: {},
      user_count: {},
    };
  }

  componentDidMount = () => {
    this.repeater = setInterval(() => {
      this.forceUpdate();
    }, 100);

    this.fetcher = util.fastInterval(() => {
      this.fetchPublished();
      this.fetchUserCount();
    }, 10000);
  };

  componentWillUnmount = () => {
    this.unmounted = true;
    clearInterval(this.repeater);
    clearInterval(this.fetcher);
  };

  // The signed update repository that installed apps read. Without one the card shows "?" and "Unknown". When
  // the request fails it keeps the last value and its age, like the other card.
  fetchPublished = async () => {
    let published = {};
    try {
      const { versions, expires, releases } = await tuf.published();
      published = {
        version: newestVersion(releases),
        metadata: versions.timestamp,
        expires: earliestExpiry(expires),
        updated_timestamp: Date.now(),
      };
    } catch (err) {
      console.error(err);
      if (err.code !== "PUBLISHED_REPOSITORY_MISSING") return;
    }
    if (!this.unmounted) this.setState({ published });
  };

  fetchUserCount = () => {
    axios
      .get(`${process.env.REACT_APP_APP_SERVER_ENTRY}/v1/admin/user-count`)
      .then((res) => {
        const resp = res.data;
        if (this.unmounted) return;
        this.setState({
          user_count: {
            value: resp,
            updated_timestamp: Date.now(),
          },
        });
      })
      .catch((err) => {
        console.error(err.message); // the error itself holds the request with the login token
      });
  };

  render() {
    const { published, user_count } = this.state;

    return (
      <>
        <div className="page-head">
          <h2>Dashboard</h2>
        </div>
        <div className="dashboard-cards">
          <button type="button" className="stat" onClick={this.props.onOpenPublish}>
            <span className="value accent big">
              {published.version ?? "?"}
              {published.version && (
                <span className="sub">
                  metadata v{published.metadata} · expires {formatDate(published.expires)}
                </span>
              )}
            </span>
            <span className="label">Currently Published Version</span>
            <span className="meta ago">{util.toRelativeTime(published.updated_timestamp)}</span>
          </button>
          <div className="stat">
            <span className="value accent big">{user_count?.value ?? "?"}</span>
            <span className="label">Total Users</span>
            <span className="meta ago">{util.toRelativeTime(user_count?.updated_timestamp)}</span>
          </div>
        </div>
      </>
    );
  }
}

export default Dashboard;
