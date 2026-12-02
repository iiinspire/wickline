// SPDX-License-Identifier: MIT
pragma solidity ^0.8.4;

interface IERC20 {
    function approve(address spender,uint256 amount) external returns(bool);
    function transfer(address to,uint256 amount) external returns(bool);
    function balanceOf(address account) external view returns(uint256);
}
interface IQuote {
    struct Params { address tokenIn; address tokenOut; uint256 amountIn; uint24 fee; uint160 sqrtPriceLimitX96; }
    function quoteExactInputSingle(Params calldata p) external returns(uint256,uint160,uint32,uint256);
}
interface IRouter {
    struct Swap { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }
    function exactInputSingle(Swap calldata p) external payable returns(uint256);
}

contract WicklineVault {
    address public immutable owner;
    address public immutable executor;
    IERC20 public immutable cash;
    IERC20 public immutable asset;
    IQuote public immutable quoter;
    IRouter public immutable router;
    uint24 public constant fee = 3000;
    // Fail closed on more than 1.20% round-trip quote loss or 0.30% fill slippage.
    uint256 public constant maxRoundTripBps = 120;
    uint256 public constant slippageBps = 30;
    uint256 public immutable cap;
    uint256 public immutable budget;
    uint256 public immutable expires;
    uint256 public spent;
    uint256 public position;
    uint256 public entrySpent;
    uint256 public entryReference;
    uint256 public lastSignalBar;
    int256 public realized;
    bool public paused;
    bool public replayOpen = true;
    bool private locked;
    event Fill(bool indexed buy,uint256 indexed bar,uint256 amountIn,uint256 amountOut,uint256 referencePrice);
    event Pause(bool paused);
    event LiveOnly();
    modifier onlyOwner(){require(msg.sender==owner,"owner"); _;}
    modifier lock(){require(!locked,"locked"); locked=true; _; locked=false;}
    constructor(address keeper,address stable,address whsk,address quoteAddr,address routerAddr,uint256 orderCap,uint256 totalCap,uint256 expiry) {
        require(keeper!=address(0) && keeper!=msg.sender && orderCap>0 && totalCap>=orderCap && expiry>block.timestamp,"configuration");
        owner=msg.sender; executor=keeper; cash=IERC20(stable); asset=IERC20(whsk); quoter=IQuote(quoteAddr); router=IRouter(routerAddr);
        cap=orderCap; budget=totalCap; expires=expiry;
    }
    function setPaused(bool value) external onlyOwner {paused=value; emit Pause(value);}
    function sealReplay() external onlyOwner {replayOpen=false; emit LiveOnly();}
    function withdraw(address token) external onlyOwner lock {
        require(token==address(cash)||token==address(asset),"token");
        paused=true; emit Pause(true);
        if(token==address(asset)){position=0; entryReference=0; entrySpent=0;}
        IERC20 coin=IERC20(token); require(coin.transfer(owner,coin.balanceOf(address(this))),"withdraw");
    }
    function quote(address a,address b,uint256 amount) private returns(uint256 out){
        (out,,,)=quoter.quoteExactInputSingle(IQuote.Params(a,b,amount,fee,0));
    }
    function swap(IERC20 from,IERC20 to,uint256 input,uint256 minOut) private returns(uint256){
        uint256 quoted=quote(address(from),address(to),input);
        require(quoted>0 && quote(address(to),address(from),quoted)*10000>=input*(10000-maxRoundTripBps),"round-trip");
        require(minOut>0 && minOut*10000>=quoted*(10000-slippageBps),"floor");
        uint256 beforeOut=to.balanceOf(address(this));
        require(from.approve(address(router),0) && from.approve(address(router),input),"approval");
        router.exactInputSingle(IRouter.Swap(address(from),address(to),fee,address(this),input,minOut,0));
        require(from.approve(address(router),0),"clear");
        uint256 filled=to.balanceOf(address(this))-beforeOut; require(filled>=minOut,"fill"); return filled;
    }
    function execute(bool buy,uint256 input,uint256 minOut,uint256 bar,uint256 refPrice,uint256 deadline) external lock {
        require(msg.sender==executor && !paused && block.timestamp<=expires,"mandate");
        require(block.timestamp<=deadline && deadline<=block.timestamp+300,"deadline");
        require(bar>lastSignalBar && bar%900==0 && bar+900<=block.timestamp && refPrice>0,"bar");
        if(!replayOpen) require(block.timestamp<bar+1800,"stale");
        if(buy){
            require(position==0 && input>0 && input<=cap && spent+input<=budget,"budget");
            position=swap(cash,asset,input,minOut); spent+=input; entrySpent=input; entryReference=refPrice;
            emit Fill(true,bar,input,position,refPrice);
        } else {
            require(position>0 && input==position,"position");
            uint256 out=swap(asset,cash,input,minOut); realized+=int256(out)-int256(entrySpent);
            position=0; entrySpent=0; entryReference=0; emit Fill(false,bar,input,out,refPrice);
        }
        lastSignalBar=bar;
    }
}
