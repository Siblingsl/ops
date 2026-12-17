@echo off
rem 夹具，不是真机；不得用于真机验收。
rem phonebeam-mock Windows 垫片：转发全部参数到 Node CLI。
node "%~dp0phonebeam-mock.cjs" %*
