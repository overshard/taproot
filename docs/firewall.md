# The Docker firewall guard

Docker writes its own iptables rules for a published port and they're checked
before ufw's, so `ports: "8080:8000"` in any compose file is open to the
internet whatever `ufw status` says. Only 853 is meant to be published here.
Docker leaves one chain alone for this, `DOCKER-USER`, which every packet
headed for a container passes first.

This goes at the end of `/etc/ufw/after.rules`, after the `COMMIT` that's
already there. `ens3` is the public interface on this VPS, and
`ip route show default` names it after `dev` on another:

```
*filter
:DOCKER-USER - [0:0]
-A DOCKER-USER -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
-A DOCKER-USER -i ens3 -p tcp -m conntrack --ctorigdstport 853 -j RETURN
-A DOCKER-USER -i ens3 -j DROP
COMMIT
```

Then `sudo ufw reload`. The first rule lets replies back in to connections a
container opened, the second lets new connections to 853 through, and the third
drops anything else arriving from the internet for a container. It matches on
the port the client dialled since Docker has already rewritten it to 8853 by
this point. Nothing here touches traffic to the host itself, so ssh and
WireGuard can't be locked out by it.

To check it, `sudo iptables -S DOCKER-USER` should list the three rules once,
DNS over TLS should still answer on a phone, and the sites should still load
and still reach the outside (dash's markets are a quick tell).

To undo it, delete the block from `/etc/ufw/after.rules`, then
`sudo iptables -F DOCKER-USER && sudo ufw reload`.

To publish another port later, add a line like the 853 one above the `DROP`.

## Keeping the browser off private addresses

Docker forwards a bridge to anything the host can route to, the WireGuard peers
on 10.77.0.0/24 included. orchard's browser.bythewood.me runs a Brave that loads
whatever page it's pointed at, so its bridge, `br-browser`, gets five more lines
in the same block, under the `-i ens3 -j DROP` line:

```
-A DOCKER-USER -i br-browser ! -o br-browser -d 10.0.0.0/8 -j DROP
-A DOCKER-USER -i br-browser ! -o br-browser -d 172.16.0.0/12 -j DROP
-A DOCKER-USER -i br-browser ! -o br-browser -d 192.168.0.0/16 -j DROP
-A DOCKER-USER -i br-browser ! -o br-browser -d 100.64.0.0/10 -j DROP
-A DOCKER-USER -i br-browser ! -o br-browser -d 169.254.0.0/16 -j DROP
```

Then `sudo ufw reload`. They only match traffic leaving that bridge, so Brave
still reaches the internet, its own page and the claude container beside it.
To check, `sudo docker exec orchard-browser-vnc socat -u /dev/null TCP:10.77.0.1:22,connect-timeout=2`
should time out and https://browser.bythewood.me should still load pages. To
undo it, delete the five lines and reload.
