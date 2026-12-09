"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getEngineStatus, loadEngine, buildLoginInput } = require("../messengerEngineRegistry");

function deps() {
  const modules = {"ws3-fca":{login(){}}, "ws3-fca-legacy":{login(){}}};
  const metadata = {"ws3-fca":{name:"ws3-fca",version:"3.5.2"},"ws3-fca-legacy":{name:"ws3-fca",version:"2.0.1"}};
  return {
    resolve:name=>"/virtual/node_modules/"+name+"/index.js",
    readFileSync:file=>JSON.stringify(metadata[file.includes("ws3-fca-legacy")?"ws3-fca-legacy":"ws3-fca"]),
    load:name=>modules[name]
  };
}
test("registry recognizes exact installed versions",()=>{
  assert.deepEqual(getEngineStatus(deps()).map(x=>[x.id,x.installed,x.selectable]),[["3.5.2",true,true],["2.0.1",true,true]]);
});
test("registry rejects missing or mismatched legacy package",()=>{
  const d=deps(); d.readFileSync=()=>JSON.stringify({name:"ws3-fca",version:"3.5.2"});
  assert.throws(()=>loadEngine("2.0.1",d),/not installed/);
});
test("engine login input preserves generation-specific appState shape",()=>{
  const state=[{key:"c_user",value:"redacted"}];
  assert.deepEqual(buildLoginInput("2.0.1",state),state);
  assert.deepEqual(buildLoginInput("3.5.2",state),{appState:state});
  assert.throws(()=>buildLoginInput("2.0.1",[]),/non-empty appState/);
});
test("real build has both callable login exports",()=>{
  assert.equal(typeof require("ws3-fca").login,"function");
  assert.equal(typeof require("ws3-fca-legacy").login,"function");
  assert.deepEqual(getEngineStatus().map(x=>[x.id,x.installed]),[["3.5.2",true],["2.0.1",true]]);
});
