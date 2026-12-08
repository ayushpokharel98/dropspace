import { useAuth } from "../../contexts/AuthContext";

const CheckVerification = () => {
    const {user} = useAuth();
    
  return <div>CheckVerification</div>;
};

export default CheckVerification;
