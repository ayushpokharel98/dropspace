import { useEffect, useState } from "react";

const useIsMobile = () => {
    const MOBILE_BREAKOUT = 640;
    const [isMobile, setIsMobile] = useState(false);
    useEffect(()=>{
        const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKOUT -1}px)`);
        const onChange = () => {
            setIsMobile(window.innerWidth < MOBILE_BREAKOUT);
        };

        mql.addEventListener("change", onChange);
        setIsMobile(window.innerWidth < MOBILE_BREAKOUT);

        return ()=> mql.removeEventListener("change", onChange);
    }, [])
  return isMobile
}

export default useIsMobile