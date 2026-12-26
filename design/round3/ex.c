#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <sys/socket.h>
#include <unistd.h>
int main(){for(int unread=0;unread<2;unread++){int s[2];char m[128]={0};socketpair(AF_UNIX,SOCK_SEQPACKET,0,s);
 if(unread)send(s[0],m,128,0); m[0]=18; send(s[1],m,128,0); close(s[1]);
 for(int i=0;i<3;i++){errno=0;ssize_t n=recv(s[0],m,128,MSG_DONTWAIT|MSG_TRUNC);printf("unread=%d recv %d: %zd %s\n",unread,i,n,errno?strerror(errno):"");}}}
