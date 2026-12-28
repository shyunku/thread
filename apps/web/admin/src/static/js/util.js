const util = {
    toRelativeTime: (timestamp, fallback) => {
        if(!timestamp) {
            return fallback || 'Unknown';
        }

        let current = Date.now();
        let diff = (current - timestamp) / 1000;

        let diffSec = Math.floor(diff);
        let converted;

        if(diffSec === 0){
            return 'Just now';
        }else if(diffSec < 60){
            converted = diffSec;
            return `${converted} second${converted > 1 ? 's' :''} ago`;
        }else if(diffSec < 60 * 60){
            converted = Math.floor(diffSec / (60));
            return `${converted} minute${converted > 1 ? 's' :''} ago`;
        }else if(diffSec < 60 * 60 * 24){
            converted = Math.floor(diffSec / (60 * 60));
            return `${converted} hour${converted > 1 ? 's' :''} ago`;
        }else if(diffSec < 60 * 60 * 24 * 30){
            converted = Math.floor(diffSec / (60 * 60 * 24));
            return `${converted} day${converted > 1 ? 's' :''} ago`;
        }else if(diffSec < 60 * 60 * 24 * 365){
            converted = Math.floor(diffSec / (60 * 60 * 24 * 30));
            return `${converted} month${converted > 1 ? 's' :''} ago`;
        }else if(diffSec > 0){
            converted = Math.floor(diffSec / (60 * 60 * 24 * 365));
            return `${converted} year${converted > 1 ? 's' :''} ago`;
        }else{
            return 'Future';
        }
    },
    fastInterval: (func, period) => {
        func();
        return setInterval(func, period);
    }
};

export default util;
