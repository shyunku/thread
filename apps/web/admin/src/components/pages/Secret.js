import { Component } from "react";

import TopBanner from "components/fragments/TopBanner";

import sha256 from 'sha256';

class Secret extends Component {
    constructor(props) {
        super(props);

        this.state = {
            pw_input: "",
            pw2_input: ""
        };
    }

    inputChangeHandler = e => {
        this.setState({
            [`${e.target.name}_input`]: e.target.value
        });
    }

    render() {
        const {
            pw_input, 
            pw2_input
        } = this.state;

        let verified = pw_input === pw2_input;

        return(
            <div className="page login secret">
                <TopBanner/>
                <div className="login-area">
                    <div className="login-card">
                        <img className="logo" src={process.env.PUBLIC_URL + "/logo192.png"} alt=""/>
                        <div className="title">Secret Page</div>
                        <div className="description">How did you get here?!</div>
                        <input className="field" placeholder="Your password..."
                            onChange={this.inputChangeHandler} value={pw_input} name="pw" type="password"></input>
                        <input className="field" placeholder="Your password once again..."
                            onChange={this.inputChangeHandler} value={pw2_input} name="pw2" type="password"></input>
                        <div className="hash">{sha256(pw_input)}</div>
                        <span className={"tag " + (verified ? 'ok' : 'bad')}>{verified ? 'Identical' : 'Unidentical'}</span>
                    </div>
                </div>
            </div>
        );
    }
}

export default Secret;
