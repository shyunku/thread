import {act,fireEvent,render,screen} from "@testing-library/react";
import TopBar from "./TopBar";
import IpcSender from "../utils/IpcSender";
jest.mock("../utils/IpcSender",()=>({
 onAll:jest.fn(),off:jest.fn(),releaseAlerts:{get:jest.fn()},
 system:{isMaximized:jest.fn(),minimizeWindow:jest.fn(),toggleMaximizeWindow:jest.fn(),closeWindow:jest.fn()}
}));
test("update indicator opens the notice and the version sits beside the logo",()=>{
 const listeners={};
 IpcSender.onAll.mockImplementation((topic,receive)=>{listeners[topic]=receive;return receive;});
 IpcSender.releaseAlerts.get.mockImplementation(receive=>receive({success:true,data:null}));
 const open=jest.fn();window.addEventListener("thread:open-update",open);
 const view=render(<TopBar/>);
 expect(screen.queryByRole("button",{name:/업데이트 다운로드 가능/})).toBeNull();
 act(()=>listeners["release-alert/available"]({success:true,data:{version:"2.0.0",status:"available"}}));
 const button=screen.getByRole("button",{name:/업데이트 다운로드 가능/});
 expect(button.nextElementSibling).toHaveClass("menu-section");
 expect(screen.getByText(/^(DEV|Thread \d)/).closest(".brand")).not.toBeNull();
 expect(button).toHaveTextContent("업데이트");
 act(()=>listeners["release-alert/available"]({success:true,data:{version:"2.0.0",status:"ready"}}));
 expect(screen.getByRole("button",{name:/설치 준비 완료/})).toHaveTextContent("업데이트");
 act(()=>listeners["release-alert/available"]({success:true,data:{version:"2.0.0",status:"ready",installFailed:true}}));
 expect(screen.getByRole("button",{name:/실패/})).toHaveTextContent("업데이트 실패");
 fireEvent.click(button);expect(open).toHaveBeenCalledTimes(1);
 view.unmount();window.removeEventListener("thread:open-update",open);
});

// #113: it asked isMaximizable (true for any resizable window), so a window that was not
// maximized showed 이전 크기로, and restore() on it did nothing.
test("the maximize button shows the window's real state and main toggles it",()=>{
 const listeners={},order=[];
 IpcSender.onAll.mockImplementation((topic,receive)=>{order.push(topic);listeners[topic]=receive;return receive;});
 IpcSender.releaseAlerts.get.mockImplementation(receive=>receive({success:true,data:null}));
 IpcSender.system.isMaximized.mockImplementation(receive=>{order.push("isMaximized");receive({success:true,data:false});});
 IpcSender.system.toggleMaximizeWindow.mockImplementation(receive=>receive({success:true,data:true}));
 const view=render(<TopBar/>);
 // Listening before asking, so a change right after the answer is not lost.
 expect(order.indexOf("win_state_changed")).toBeLessThan(order.indexOf("isMaximized"));
 fireEvent.click(screen.getByRole("button",{name:"최대화"}));
 expect(IpcSender.system.toggleMaximizeWindow).toHaveBeenCalledTimes(1);
 const restore=screen.getByRole("button",{name:"이전 크기로"});
 IpcSender.system.toggleMaximizeWindow.mockImplementation(receive=>receive({success:true,data:false}));
 fireEvent.click(restore);
 expect(IpcSender.system.toggleMaximizeWindow).toHaveBeenCalledTimes(2);
 expect(screen.getByRole("button",{name:"최대화"})).toBeInTheDocument();
 // Changes made elsewhere (a double click on the bar, Win+↑) come as events.
 act(()=>listeners.win_state_changed({success:true,data:"maximize"}));
 expect(screen.getByRole("button",{name:"이전 크기로"})).toBeInTheDocument();
 act(()=>listeners.win_state_changed({success:true,data:"unmaximize"}));
 expect(screen.getByRole("button",{name:"최대화"})).toBeInTheDocument();
 view.unmount();
});

// #114.5 review: the AI confirm window keeps Ctrl K (a search would draw the quick add again).
test("Ctrl K goes to the search, but not while a window that keeps the search out is open",()=>{
 IpcSender.releaseAlerts.get.mockImplementation(receive=>receive({success:true,data:null}));
 const view=render(<TopBar/>);
 const search=screen.getByRole("textbox",{name:"현재 카테고리에서 할 일 검색"});
 const blocker=document.createElement("div");blocker.setAttribute("data-blocks-search","");
 const inside=document.createElement("button");blocker.appendChild(inside);document.body.appendChild(blocker);
 inside.focus();
 fireEvent.keyDown(window,{key:"k",ctrlKey:true});
 expect(document.activeElement).toBe(inside);
 blocker.remove();
 fireEvent.keyDown(window,{key:"k",ctrlKey:true});
 expect(document.activeElement).toBe(search);
 view.unmount();
});
