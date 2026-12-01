module.exports = async context => {
  // 当前打包器也会给 portable 注入管理员更新助手。本软件没有全机安装/自动更新，
  // 明确关闭该多余辅助程序；不调整系统权限、不修改安全设置、不修改 node_modules。
  for (const target of context.targets) {
    if(target.name==='portable')target.options.packElevateHelper=false;
  }
};
