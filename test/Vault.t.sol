// SPDX-License-Identifier: MIT
pragma solidity ^0.8.4;
import "../contracts/WicklineVault.sol";
interface Vm {function warp(uint256) external;}
contract MockCoin is IERC20 {
    mapping(address=>uint256) public override balanceOf;
    mapping(address=>mapping(address=>uint256)) public allowance;
    function mint(address who,uint256 amount) external {balanceOf[who]+=amount;}
    function approve(address a,uint256 n) external override returns(bool){allowance[msg.sender][a]=n;return true;}
    function transfer(address a,uint256 n) external override returns(bool){balanceOf[msg.sender]-=n;balanceOf[a]+=n;return true;}
    function take(address a,uint256 n) external {allowance[a][msg.sender]-=n;balanceOf[a]-=n;}
}
contract MockPool is IRouter,IQuote {
    uint256 public rate=9990;
    function setRate(uint256 n) external {rate=n;}
    function quoteExactInputSingle(IQuote.Params calldata p) external view override returns(uint256,uint160,uint32,uint256){return(p.amountIn*rate/10000,0,0,0);}
    function exactInputSingle(IRouter.Swap calldata p) external payable override returns(uint256 out){
        MockCoin(p.tokenIn).take(msg.sender,p.amountIn); out=p.amountIn*rate/10000;
        require(out>=p.amountOutMinimum); MockCoin(p.tokenOut).mint(p.recipient,out);
    }
}
contract Executor {
    function run(WicklineVault v,bool buy,uint256 input,uint256 minOut,uint256 bar) external {
        v.execute(buy,input,minOut,bar,100000,block.timestamp+60);
    }
}
contract VaultTest {
    MockCoin a; MockCoin b; MockPool p; WicklineVault v; Executor e;
    Vm constant vm=Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    function setUp() public {vm.warp(90000);a=new MockCoin();b=new MockCoin();p=new MockPool();e=new Executor();
        v=new WicklineVault(address(e),address(a),address(b),address(p),address(p),10000,15000,100000);a.mint(address(v),20000);}
    function reject(bool buy,uint256 input,uint256 floor,uint256 bar) private {
        (bool ok,)=address(e).call(abi.encodeWithSelector(e.run.selector,v,buy,input,floor,bar));require(!ok,"accepted");
    }
    function testCycle() public {e.run(v,true,10000,9980,85500);require(v.position()==9990 && v.spent()==10000);reject(false,9990,9975,85500);
        e.run(v,false,9990,9975,86400); require(v.position()==0 && v.realized()==-20);reject(true,10000,9980,87300);}
    function testRejectedOrders() public {reject(true,10001,9981,85500); reject(true,10000,998,85500);p.setRate(9800);reject(true,10000,9780,85500);
        require(a.balanceOf(address(v))==20000 && v.lastSignalBar()==0 && v.position()==0);}
    function testMandate() public { (bool ok,)=address(v).call(abi.encodeWithSelector(v.execute.selector,true,10000,9980,85500,1,90030));
        require(!ok); v.setPaused(true);reject(true,10000,9980,85500);v.setPaused(false);v.sealReplay();reject(true,10000,9980,85500);
        e.run(v,true,10000,9980,89100); vm.warp(101700);reject(false,9990,9975,100800);v.withdraw(address(b));require(b.balanceOf(address(this))==9990 && v.paused());}
}
